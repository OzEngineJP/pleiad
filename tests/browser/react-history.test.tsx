// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { createRoot } from 'react-dom/client';
import { createHistoryBodies } from '../../web/ui/history/HistoryBodies';
import { TerminalOutput, CommandOutput, ShellSkip } from '../../web/ui/history/TerminalOutput';
import { WorkCommandDetail } from '../../web/ui/conversation-support/WorkCommandDetail';
import { mountWorkCommand } from '../../web/ui/conversation-support/mountWorkCommand';
import { CompactionBoundaryContents, CompactionControls, ContextStripStatus, ContextUsage, RebuildBoundaryContents } from '../../web/ui/history/ContextUsage';
import { MarkdownBody, UserMessageBody } from '../../web/ui/history/MessageBody';
import { AuthFailure, AuthFailureContents } from '../../web/ui/history/AuthFailure';
import { BrowserHandoffCard, ChromeWaitContents } from '../../web/ui/history/BrowserHandoffCard';
import { ComputerApprovalBody, HostApprovalNotice, PermissionCard } from '../../web/ui/history/PermissionCard';
import { approvalApps, approvalHeading, lockWaitBox } from '../../web/computer-use.mjs';
import { QuestionCard } from '../../web/ui/history/QuestionCard';
import { SecretRequestCard } from '../../web/ui/history/SecretRequestCard';
import { PresentContents } from '../../web/ui/history/PresentCard';
import { chatRefOf, findChatItem } from '../../web/chat-ref.mjs';
import { PRESENT_PRESS_BYTES, PRESENT_PRESS_PIXELS, pressReason } from '../../web/present-lazy.mjs';
import { TimelineEvent, type TimelineEventData } from '../../web/ui/history/TimelineEvent';
import { ToolInputJson, ToolLog } from '../../web/ui/history/ToolLog';
import { createHistoryActions } from '../../web/history-actions.mjs';
import { createHistoryApprovals, mountSecretRequest } from '../../web/history-approvals.mjs';
import { toolNodes } from '../../web/channels/thread-tools.mjs';
import { SystemMessage } from '../../web/ui/history/SystemMessage';
import { RailTip } from '../../web/ui/conversation-support/RailTip';
import { excerptPieces } from '../../web/conversation-nav.mjs';
import { OlderHistory } from '../../web/ui/history/HistoryWait';
import { ScheduledOutbox } from '../../web/ui/history/ScheduledOutbox';
import { makeBranchRow } from '../../web/branch-view.mjs';
import { createClientInterrupt, interruptLineText } from '../../web/interrupt.mjs';
import { ACTIVITY_LABEL, createLiveTurn } from '../../web/live-turn.mjs';
import { createMessageRows } from '../../web/history/message-rows.mjs';
import { paintHistoryBoundaries } from '../../web/history-boundaries.mjs';
import { el } from '../../web/dom.mjs';
import { fmt } from '../../web/i18n.mjs';
import { t } from '../../web/ui/history/history-text';

test('computer approval shows the normalised executable location and the applicable explanation', () => {
  const path = 'c:/windows/system32/notepad.exe';
  const approval = approvalApps({
    agent: { label: 'Claude' },
    apps: [{ id: `exe:${path}`, name: 'メモ帳', risk: 'normal' }],
    first: true,
  })!;
  const heading = approvalHeading(approval);
  const view = render(<ComputerApprovalBody approval={approval} heading={heading} />);
  expect(view.getByText('Claude に「メモ帳」の操作を許可しますか？')).toBeTruthy();
  expect(view.getByText(path).classList.contains('mono')).toBe(true);
  expect(view.getByText(path).title).toBe(path);
  expect(view.getByText(/Esc でいつでも止められます/)).toBeTruthy();
  expect(view.container.textContent).not.toContain('{');

  view.rerender(<ComputerApprovalBody approval={{ ...approval, first: false, high: true }} heading={heading} />);
  expect(view.queryByText(/Esc でいつでも止められます/)).toBeNull();
  expect(view.getByText(/^⚠/)).toBeTruthy();
});
import { paintAuthFailure } from '../../web/auth-expired.mjs';
import { browserHandoffView } from '../lib/legacy-browser-handoff-card.mjs';
import { chromeWaitView } from '../lib/legacy-chrome-wait-card.mjs';
import { applyToolResult, renderAssistantMarkdown, renderToolCall } from '../../web/render.mjs';
import { createConversationToc } from '../../web/conversation-toc.mjs';
import { renderPresent } from '../lib/legacy-history-present.mjs';
import { attachmentListItem, paintUserBody } from '../../web/user-message.mjs';
import { createHistoryMessageActions } from '../../web/message-actions.mjs';
import { createMessageOverlays } from '../../web/ui/components/MessageOverlays';
import { DeliveryFailure } from '../../web/ui/history/DeliveryFailure';
import { sendFailureRecovery } from '../../web/send-fail.mjs';
import { createEditMode } from '../../web/composer/edit-mode.mjs';
import { presentResendBand } from '../../web/ui/history/ResendBand';
import { DelegateRouting } from '../../web/ui/history/DelegateCard';
import { registerFoldControls } from '../../web/ui/history/FoldControls';
import { revealFold } from '../../web/fold.mjs';
import { testRows } from '../lib/conversation-rows.mjs';

vi.mock('../../web/md-mermaid-browser.mjs', () => ({ installMarkdownMermaid: vi.fn() }));

test('a task notice projects the result, full notice, and child action into the history row', async () => {
  const host = document.createElement('div');
  document.body.append(host);
  const history = createHistoryBodies(host, () => createRoot(document.createDocumentFragment()));
  const open = vi.fn();
  const unobserve = vi.fn();
  const observe = vi.fn(() => unobserve);
  const logo = document.createElement('span');
  logo.textContent = 'Claude';
  const { systemHistoryNode } = createMessageRows({
    historyBodies: history, taskById: () => ({ taskId: 'ply-task-aaaa', title: 'Shared task' }),
    TASK_STATUS: { failed: 'Failed' }, routingLogo: () => logo, watchValueWidth: observe, openWork: open,
  });
  const full = [
    '[Pleiad task completion notice / ply-task-aaaa]', 'Backend: claude', 'Status: failed', 'Task: Diagnose it',
    "Result (the child agent's report):", 'See https://example.test/notes.',
    'Continue the work needed for the original request.',
  ].join('\n');
  const row = systemHistoryNode({ internalTaskNotice: true, text: full, at: new Date().toISOString() }, true);
  act(() => {
    host.append(row);
    history.commit();
  });
  expect(row.classList.contains('failed')).toBe(true);
  expect(logo.getAttribute('aria-hidden')).toBe('true');
  const summary = row.querySelector('summary');
  expect(summary.getAttribute('aria-label')).toContain('Shared task');
  fireEvent.click(summary);
  expect(summary.parentElement.open).toBe(true);
  expect(within(row.querySelector('.sys-fold > .sys-body')).getByRole('link').getAttribute('href')).toBe('https://example.test/notes');
  expect(row.querySelector('.tc-json .sys-body').textContent).toContain('Diagnose it');
  fireEvent.click(within(row).getByRole('button', { name: t('timeline.delegate.openChild') }));
  expect(open).toHaveBeenCalledWith('t:ply-task-aaaa', null, { from: 'card' });
  expect(observe).toHaveBeenCalledWith(row.querySelector('.tn-res'));
  await act(async () => row.remove());
  expect(unobserve).toHaveBeenCalledTimes(1);
  history.dispose();
  host.remove();
});

test('release hands over the bodies of a pane about to be emptied: the roots unmount later, others stay', async () => {
  const host = document.createElement('div');
  const outside = document.createElement('div');
  document.body.append(host, outside);
  const unmounts: string[] = [];
  const history = createHistoryBodies(host, () => {
    const root = createRoot(document.createDocumentFragment());
    const unmount = root.unmount.bind(root);
    root.unmount = () => { unmounts.push('unmount'); unmount(); };
    return root;
  });
  history.observe(outside);
  const rows = [document.createElement('div'), document.createElement('div')];
  host.append(...rows);
  const kept = document.createElement('div');
  outside.append(kept);
  act(() => {
    history.project(rows[0], <b>first</b>);
    history.project(rows[1], <b>second</b>);
    history.project(kept, <b>kept</b>);
  });
  expect(host.textContent).toBe('firstsecond');
  history.release(host);
  host.replaceChildren(document.createElement('hr'));
  await act(async () => { await Promise.resolve(); });
  expect(host.textContent).toBe('');
  await vi.waitFor(() => expect(unmounts).toHaveLength(2));
  expect(outside.textContent).toBe('kept');
  history.dispose();
  expect(unmounts).toHaveLength(3);
  host.remove();
  outside.remove();
});

test('disposing history unmounts the activity and released rows exactly once even before idle', () => {
  const host = document.createElement('div');
  const row = document.createElement('div');
  host.append(row);
  const unmounts: number[] = [];
  const history = createHistoryBodies(host, () => {
    const index = unmounts.push(0) - 1;
    return { render: vi.fn(), unmount: () => { unmounts[index]++; } };
  });
  let idle!: () => void;
  vi.stubGlobal('requestIdleCallback', (run: () => void) => { idle = run; });
  try {
    history.runningTools(document.createElement('div'));
    history.project(row, <b>text</b>);
    history.release(host);
    expect(unmounts).toEqual([0, 0]);
    history.dispose();
    expect(unmounts).toEqual([1, 1]);
    idle();
    expect(unmounts).toEqual([1, 1]);
  } finally {
    vi.unstubAllGlobals();
    history.dispose();
  }
});

test('the editing band keeps focus during draft changes and restores the original draft after cancellation', async () => {
  const view = render(<form><div className="cbox"><div className="crow">
    <textarea /><button type="button">Send</button>
  </div></div></form>);
  const form = view.container.querySelector('form')!;
  const cbox = form.querySelector('.cbox')!;
  const prompt = form.querySelector('textarea')!;
  const send = form.querySelector('button')!;
  let resolveSend: (accepted: boolean) => void = () => {};
  let attached: object[] = [];
  prompt.value = 'draft in progress';
  const host = {
    read: () => ({ text: prompt.value, attached }),
    write: (content: { text: string; attached: object[] }) => { prompt.value = content.text; attached = content.attached; },
    send: vi.fn(() => new Promise<boolean>(resolve => { resolveSend = resolve; })),
    branch: vi.fn(async () => false),
  };
  const edit = createEditMode({
    composer: { els: { composer: form, cbox, prompt, send }, focus: () => prompt.focus() },
    t, host,
    mountBand: (note: HTMLElement, row: HTMLElement, actions: Parameters<typeof presentResendBand>[3]) =>
      presentResendBand(createRoot(document.createDocumentFragment()), note, row, actions),
  });
  const tail = { any: true, users: 1, saved: 1 };
  try {
    edit.begin({ id: 'first', time: '09:10', tail }, { text: 'original', attached: [] }, { focus: 'send' });
    const button = view.getByRole('button', { name: name => name.startsWith(t('chat.resend.send')) });
    expect(document.activeElement).toBe(button);
    fireEvent.click(button);
    expect(button).toHaveProperty('disabled', true);
    expect(button.querySelector('.run')).not.toBeNull();
    resolveSend(false);
    await waitFor(() => expect(button).toHaveProperty('disabled', false));
    expect(prompt.value).toBe('original');

    prompt.value = 'edited';
    edit.begin({ id: 'second', time: '09:15', tail }, { text: 'other', attached: [] });
    const keep = view.getByRole('button', { name: t('chat.resend.switchKeep') });
    expect(document.activeElement).toBe(keep);
    edit.refresh();
    expect(document.activeElement).toBe(keep);
    fireEvent.click(keep);
    expect(document.activeElement).toBe(prompt);
    expect(edit.id).toBe('first');
    fireEvent.click(view.getByRole('button', { name: t('chat.resend.cancelEdit') }));
    expect(prompt.value).toBe('draft in progress');
    expect(view.queryByRole('group', { name: t('chat.resend.group') })).toBeNull();
  } finally {
    edit.destroy();
  }
});

test('the rebuild boundary shows only the running mark while building, then one recover line that can open the handed-over content', () => {
  const open = vi.fn();
  const building = render(<RebuildBoundaryContents entry={{ phase: 'start', kind: 'recover' }} open={open} />);
  expect(building.container.textContent).toBe('');
  expect(building.container.querySelector('.run')).not.toBeNull();
  building.unmount();
  const done = render(<RebuildBoundaryContents entry={{ phase: 'complete', kind: 'recover', ref: 'rebuild-1', stats: { users: 3, turns: 2 } }} open={open} />);
  expect(done.container.querySelector('strong')?.textContent).toBe(t('contextRebuild.recovered'));
  expect(done.container.querySelector('svg.boundary-kind')).not.toBeNull();
  fireEvent.click(done.getByRole('button', { name: t('contextRebuild.openFull') }));
  expect(open).toHaveBeenCalledTimes(1);
  done.rerender(<RebuildBoundaryContents entry={{ phase: 'complete', kind: 'switch', ref: 'rebuild-2' }} open={open} />);
  expect(done.container.querySelector('svg.boundary-kind')).toBeNull();
  expect(done.container.querySelector('strong')?.textContent).toBe(t('contextRebuild.done'));
});

test('the building mark of a rebuild is placed in the thread, while a compaction start is not drawn', () => {
  const thread = document.createElement('div');
  thread.innerHTML = '<div class="mw"><div class="m" data-uuid="u1" data-at="2026-12-09T10:30:00Z"></div></div>';
  const rows: string[] = [];
  paintHistoryBoundaries({
    thread, floor: null, handoff: null,
    compactions: [{ id: 'c1', phase: 'start', at: Date.parse('2026-12-09T10:29:00Z') }],
    rebuilds: [{ id: 'rb', phase: 'start', kind: 'recover', at: Date.parse('2026-12-09T10:30:00Z') - 1 }],
    append: (node: HTMLElement, key: string) => { rows.push(key); thread.append(node); return node; },
    compactionBoundary: () => document.createElement('div'),
    rebuildBoundary: () => document.createElement('div'),
    handoffBoundary: () => document.createElement('div'),
  });
  expect(rows).toEqual(['rebuild:rb']);
});

test('the compact context strip announces the current phase and keeps its actions separate', () => {
  const retry = vi.fn();
  const view = render(<ContextStripStatus id="contextStripText" phase="rebuilding" narrow />);
  expect(view.getByRole('status').textContent).toBe('');
  expect(view.container.querySelector('.run')).not.toBeNull();
  view.rerender(<ContextStripStatus id="contextStripText" phase="failed" reason="offline" retry={retry} narrow />);
  expect(view.getByRole('status').textContent).toBe(t('compaction.failedShort'));
  expect(view.getByRole('status').getAttribute('title')).toBe('offline');
  fireEvent.click(view.getByRole('button', { name: t('compaction.retry') }));
  expect(retry).toHaveBeenCalledTimes(1);
  view.rerender(<ContextStripStatus id="contextStripText" />);
  expect(view.getByRole('status').getAttribute('title')).toBeNull();
  expect(view.queryByRole('button')).toBeNull();
});

test('a worktree update preserves the open request and its keyboard focus', () => {
  const logo = document.createElement('span');
  const target = { label: 'Agent', automatic: true, logo };
  const view = render(<DelegateRouting request="Review https://example.com/report" target={target} />);
  const button = view.getByRole('button', { name: t('dialog.work.showFull') });
  button.focus();
  fireEvent.click(button);
  view.rerender(<DelegateRouting request="Review https://example.com/report" target={target}
    worktree={{ path: 'D:/work', branch: 'review' }} />);
  expect(view.getByRole('link').getAttribute('href')).toBe('https://example.com/report');
  expect(view.getByText('review')).toBeTruthy();
  expect(button.getAttribute('aria-expanded')).toBe('true');
  expect(document.activeElement).toBe(button);
});

test('work command shows a read failure alongside the last output and clears it on the next refresh', async () => {
  const { container } = render(<div />);
  const host = container.firstElementChild as HTMLElement;
  const task = { id: 'task', command: 'git status' };
  const read = vi.fn()
    .mockResolvedValueOnce({ task: { ...task, output: 'first output' } })
    .mockRejectedValueOnce(new Error('temporary read failure'))
    .mockResolvedValueOnce({ task: { ...task, output: 'fresh output' } });
  const command = mountWorkCommand(host, { key: 'task', live: true, task, entry: { sessionId: 'session' } }, {
    createRoot, read, canRead: () => true, changed: vi.fn(), autoRefresh: false,
  });
  try {
    await act(() => command.refresh());
    await act(() => command.refresh());
    expect(host.textContent).toContain('first output');
    expect(host.textContent).toContain('temporary read failure');
    await act(() => command.refresh());
    expect(host.textContent).toContain('fresh output');
    expect(host.textContent).not.toContain('temporary read failure');
  } finally {
    act(() => command.dispose());
  }
});

test('computer wait shows the current holder and opens that conversation', () => {
  const { container } = render(<div />);
  const history = createHistoryBodies(container, () => createRoot(document.createDocumentFragment()));
  const open = vi.fn();
  try {
    const row = lockWaitBox({ sessionId: 'other', title: 'Other task' }, Date.now() - 62_000, open, history.computerWait);
    container.appendChild(row);
    expect(row.getAttribute('role')).toBe('status');
    expect(row.textContent).toContain('Other task');
    expect(row.querySelector('.tc-elapsed')?.textContent).toMatch(/^1:0/);
    fireEvent.click(row.querySelector('button')!);
    expect(open).toHaveBeenCalledWith('other');
  } finally {
    history.dispose();
  }
});

vi.mock('../../web/i18n.mjs', async () => {
  const [{ default: i18next }, { default: ui }, { default: tabs }, { default: control }] = await Promise.all([
    import('i18next'), import('../../web/locales/ja/ui.json'), import('../../web/locales/ja/tabs.json'),
    import('../../web/locales/ja/control.json'),
  ]);
  const translations = i18next.createInstance();
  await translations.init({
    lng: 'ja', defaultNS: 'ui', resources: { ja: { ui, tabs, control } }, interpolation: { escapeValue: false },
  });
  return {
    lang: 'ja', t: translations.t.bind(translations), fmt: { number: (n: number) => n.toLocaleString('ja') },
    KEY_LABELS: { sendKeys: 'Ctrl+Enter', scheduleKeys: 'Ctrl+Shift+Enter' },
  };
});

afterEach(cleanup);

test('history rows keep their time and use the message as the target of the menu', () => {
  const { container } = render(<div />);
  const history = createHistoryBodies(container, () => createRoot(document.createDocumentFragment()));
  const openMessageMenu = vi.fn();
  const actions = createHistoryMessageActions({ openMessageMenu, historyBodies: history });
  const row = el('div', 'm user');
  const who = el('div', 'who');
  who.append(el('span', null, 'Sender'));
  row.append(who);
  container.append(row);
  try {
    actions.messageHeader(row, who, '09:41', true);
    history.commit();
    const more = within(who).getByRole('button', { name: t('chat.message.more') });
    fireEvent.click(more);
    expect(openMessageMenu).toHaveBeenCalledWith({ m: row, part: false }, { via: more });
    expect(who.querySelector('.when')?.textContent).toBe('09:41');
    actions.stripActions(row);
    expect(within(who).queryAllByRole('button')).toHaveLength(0);
    expect(who.textContent).toBe('Sender09:41');
  } finally { history.dispose(); }
});

test('the source dialog switches recipients, copies their text, and restores focus', async () => {
  const opener = render(<button>Open source</button>).getByRole('button');
  const dialog = HTMLDialogElement.prototype;
  const { showModal, close } = dialog;
  dialog.showModal = function () { this.open = true; };
  dialog.close = function () { this.open = false; };
  const overlays = createMessageOverlays(() => createRoot(document.createDocumentFragment()));
  const copyText = vi.fn().mockResolvedValue(true);
  try {
    overlays.source({
      opener, copyText, copiedDuration: 1200,
      variants: [{ label: 'First agent', text: 'First text' }, { label: 'Second agent', text: 'Second text', at: '09:41' }],
      labels: { title: 'Source', sourceFor: 'Recipients', close: 'Close', closeHint: 'Escape', copy: 'Copy', copied: 'Copied' },
    });
    const view = within(document.body).getByRole('dialog', { name: 'Source' });
    expect(document.activeElement).toBe(within(view).getByText('First text'));
    const second = within(view).getByRole('button', { name: 'Second agent' });
    fireEvent.click(second);
    expect(second.getAttribute('aria-pressed')).toBe('true');
    expect(within(view).getByText('09:41')).toBeTruthy();
    fireEvent.click(within(view).getByRole('button', { name: 'Copy' }));
    await within(view).findByRole('button', { name: 'Copied' });
    expect(copyText).toHaveBeenCalledWith('Second text');
    fireEvent.click(within(view).getByRole('button', { name: 'Close' }));
    expect(document.activeElement).toBe(opener);
  } finally {
    const remaining = within(document.body).queryByRole('button', { name: 'Close' });
    if (remaining) fireEvent.click(remaining);
    dialog.showModal = showModal;
    dialog.close = close;
  }
});

test('scheduled messages preserve their actions and errors on time refresh', async () => {
  const now = Date.now();
  const entry = { id: 'scheduled', at: now + 60_000, args: { prompt: 'hello' } };
  const actions = { now: vi.fn().mockRejectedValue(new Error('send failed')), edit: vi.fn(), cancel: vi.fn() };
  const view = render(<ScheduledOutbox entries={[entry]} actions={actions} now={now} />);
  const more = view.getByRole('button', { name: t('schedule.rowMore') });
  fireEvent.click(more);
  expect(more.getAttribute('aria-expanded')).toBe('true');
  const send = view.getByRole('button', { name: t('schedule.sendNow') }) as HTMLButtonElement;
  view.rerender(<ScheduledOutbox entries={[entry]} actions={{ ...actions, sendBlocked: true }} now={now} />);
  expect(send.disabled).toBe(true);
  view.rerender(<ScheduledOutbox entries={[entry]} actions={actions} now={now} />);
  expect(send.disabled).toBe(false);
  fireEvent.click(send);
  expect(send.disabled).toBe(true);
  expect((view.getByRole('button', { name: t('schedule.rowCancel') }) as HTMLButtonElement).disabled).toBe(false);
  await view.findByText('send failed');
  expect(send.disabled).toBe(false);
  expect(actions.now).toHaveBeenCalledWith(entry);
  view.rerender(<ScheduledOutbox entries={[entry]} actions={actions} now={now + 1000} />);
  expect(more.getAttribute('aria-expanded')).toBe('true');
  expect(view.getByText('send failed')).toBeTruthy();
  view.rerender(<ScheduledOutbox entries={[{ ...entry, held: true }]} actions={actions} now={now} />);
  expect(view.queryByRole('button', { name: t('schedule.rowEdit') })).toBeNull();
  expect(view.getByRole('button', { name: t('schedule.rowCancel') })).toBeTruthy();
});

test('a failed send offers sign-in, waits, and only retries when asked', async () => {
  const agent = { id: 'example', label: 'Example agent' };
  const kit = { bodyOf: vi.fn().mockReturnValue('nologin'), on: { login: vi.fn(), cancel: vi.fn() } };
  const act = vi.fn().mockRejectedValue(new Error('still offline'));
  const onError = vi.fn();
  const state = { agent, kit, level: { level: 'no' } };
  const view = render(<DeliveryFailure recovery={sendFailureRecovery(state)} act={act} onError={onError} />);
  fireEvent.click(view.getByRole('button', { name: t('settings.agents.signIn') }));
  expect(kit.on.login).toHaveBeenCalledWith(agent);
  kit.bodyOf.mockReturnValue('pending');
  view.rerender(<DeliveryFailure recovery={sendFailureRecovery(state)} act={act} onError={onError} />);
  expect(view.getByText(t('settings.agents.loginPending'))).toBeTruthy();
  fireEvent.click(view.getByRole('button', { name: t('settings.agents.cancelLoginLabel', { agent: agent.label }) }));
  expect(kit.on.cancel).toHaveBeenCalledWith(agent);
  view.rerender(<DeliveryFailure recovery={sendFailureRecovery({ ...state, level: { level: 'usable' } })} act={act} onError={onError} />);
  expect(act).not.toHaveBeenCalled();
  const resend = view.getByRole('button', { name: t('chat.sendFail.resend') }) as HTMLButtonElement;
  fireEvent.click(resend);
  expect(act).toHaveBeenCalledWith('retry');
  expect(resend.disabled).toBe(true);
  await waitFor(() => expect(resend.disabled).toBe(false));
  expect(onError).toHaveBeenCalledWith('still offline');
});

test('a failed send releases its status container before another delivery state paints', async () => {
  const { container } = render(<div />);
  const status = el('div', 'outbox-status');
  container.append(status);
  const history = createHistoryBodies(container, () => createRoot(document.createDocumentFragment()));
  try {
    history.deliveryFailure(status, 'first', { error: 'offline', act: vi.fn(), onError: vi.fn() });
    expect(within(status).getByText('· offline', { exact: false })).toBeTruthy();
    expect(history.hasDeliveryFailure(status)).toBe(true);
    history.clearDeliveryStatus(status);
    expect(history.hasDeliveryFailure(status)).toBe(false);
    status.textContent = 'Sending';
    history.clearDeliveryStatus(status);
    expect(status.textContent).toBe('Sending');
    status.textContent = '';
    history.deliveryFailure(status, 'next', { error: 'unavailable', act: vi.fn(), onError: vi.fn() });
    expect(within(status).getByText('· unavailable', { exact: false })).toBeTruthy();
  } finally { history.dispose(); }
});

test('branch tips keep their order, keyboard navigation and selection guard', () => {
  const { container } = render(<div />);
  const history = createHistoryBodies(container, () => createRoot(document.createDocumentFragment()));
  const pick = vi.fn();
  const entries = ['A', 'B', 'C'].map(id => ({ id, name: id, n: 1 }));
  const branch = makeBranchRow('branch', entries, 'B', pick, { order: ['A', 'B', 'C'] }, history.branchRow);
  container.append(branch);
  try {
    const [selected, first, last] = Array.from(container.getElementsByTagName('button'));
    expect([selected, first, last].map(button => button.dataset.session)).toEqual(['B', 'A', 'C']);
    expect(selected.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(selected);
    expect(pick).not.toHaveBeenCalled();
    fireEvent.keyDown(selected, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(first, { key: 'End' });
    expect(document.activeElement).toBe(last);
    fireEvent.click(last);
    expect(pick).toHaveBeenCalledWith('C', branch);
    // one edge to each tip and the blue one from the current branch back to the line
    const edges = Array.from(branch.querySelectorAll('.branch-edges path'));
    expect(edges.map(edge => edge.getAttribute('class'))).toEqual(['active', '', '', 'active branch-lower']);
    (branch as any).lock();
    expect([selected, first, last].every(button => (button as HTMLButtonElement).disabled)).toBe(true);
    fireEvent.click(last);
    expect(pick).toHaveBeenCalledTimes(1);
    (branch as any).unlock();
    expect([selected, first, last].some(button => (button as HTMLButtonElement).disabled)).toBe(false);
    (branch as any).focusTip('A');
    expect(document.activeElement).toBe(first);
  } finally {
    history.dispose();
  }
});

test('the spine is redrawn with new paths and released with its element', async () => {
  const { container } = render(<div />);
  const roots: { unmounted: boolean }[] = [];
  const history = createHistoryBodies(container, () => {
    const root = createRoot(document.createDocumentFragment()), state = { unmounted: false };
    roots.push(state);
    return { render: root.render.bind(root), unmount: () => { state.unmounted = true; root.unmount(); } };
  });
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  container.append(svg);
  try {
    history.spine(svg, ['M20,0 L20,10', 'M20,20 L20,30']);
    const [first, second] = Array.from(svg.children);
    expect([first.namespaceURI, first.getAttribute('d'), second.getAttribute('d')])
      .toEqual(['http://www.w3.org/2000/svg', 'M20,0 L20,10', 'M20,20 L20,30']);
    history.spine(svg, ['M20,0 L20,40']);
    expect(svg.children.length).toBe(1);
    expect(svg.children[0]).not.toBe(first);
    svg.remove();
    await vi.waitFor(() => expect(roots.map(root => root.unmounted)).toEqual([true]));
  } finally {
    history.dispose();
  }
});

test.each([true, false])('terminal preserves escaped text, focus and status (running=%s)', running => {
  const output = { command: 'git status', output: '<output>', running, exitCode: 1, note: 'note' };
  const { container } = render(<TerminalOutput output={output} />);
  const terminal = container.querySelector<HTMLElement>('.tc-term')!;
  expect(terminal.tabIndex).toBe(0);
  expect(terminal.querySelector('.tc-term-command')?.textContent).toBe('$ git status');
  expect(terminal.querySelector('output')).toBeNull();
  expect(terminal.textContent).toBe('$ git status\n<output>\nnote\n' + (running ? '' : 'exit 1'));
  expect(Boolean(terminal.querySelector('.tc-term-cursor'))).toBe(running);
});

test('work command keeps the same terminal as output arrives and preserves scrollback', () => {
  const view = render(<WorkCommandDetail status="" location="" />);
  const terminal = view.getByLabelText(t('dialog.work.outputLabel'));
  expect(terminal.textContent).toBe('');
  let height = 1000;
  Object.defineProperties(terminal, {
    clientHeight: { value: 100 },
    scrollHeight: { get: () => height },
  });
  terminal.scrollTop = 30;
  fireEvent.scroll(terminal);
  height = 1200;
  view.rerender(<WorkCommandDetail status="running" location="d:/repo" output={{ command: 'git status', output: 'first' }} />);
  expect(view.getByLabelText(t('dialog.work.outputLabel'))).toBe(terminal);
  expect(terminal.scrollTop).toBe(30);
  expect(terminal.textContent).toContain('first');
  terminal.scrollTop = 1100;
  fireEvent.scroll(terminal);
  height = 1500;
  view.rerender(<WorkCommandDetail status="done" location="d:/repo" output={{ command: 'git status', output: 'second' }} />);
  expect(terminal.scrollTop).toBe(1500);
  expect(terminal.textContent).toContain('second');
});

test('shell output preserves folding and stop', () => {
  const message = { kind: 'shell', command: 'status', stdout: 'one\ntwo\n', stderr: 'warning', exitCode: 1 };
  const stop = vi.fn();
  const view = render(<CommandOutput message={message} />);
  const stdout = view.getByText('出力 · 2 行').closest('details');
  const stderr = view.getByText('warning', { selector: 'summary .first' }).closest('details');
  expect(stdout?.open).toBe(false);
  expect(stderr?.open).toBe(false);
  expect(stdout?.querySelector('pre')).toMatchObject({ textContent: 'one\ntwo\n', className: 'cmd-out wide' });
  expect(stderr?.querySelector('pre')?.textContent).toBe('warning');
  expect(view.getByText('! status')).toBeTruthy();
  expect(view.getByText(t('chat.shell.failed', { code: 1 }))).toBeTruthy();
  view.rerender(<CommandOutput message={{ ...message, running: true }} stop={stop} />);
  fireEvent.click(view.container.querySelector('.stop')!);
  expect(stop).toHaveBeenCalledTimes(1);
});

test('saved commands fold their output and empty shell results omit exit codes', () => {
  const view = render(<CommandOutput message={{ kind: 'command', command: '/model opus', output: 'Set model to opus' }} />);
  expect(view.getByText('コマンド')).toBeTruthy();
  expect(view.getByText('/model opus')).toBeTruthy();
  expect(view.getByText('Set model to opus').closest('details')?.open).toBe(false);
  view.rerender(<CommandOutput message={{ kind: 'shell', command: 'mkdir -p out' }} />);
  expect(view.getByText('出力なし')).toBeTruthy();
  expect(view.container.querySelector('details')).toBeNull();
  expect(view.container.textContent).not.toContain('exit');
});

test('the history map tooltip shows the same excerpt tokens as the contents list', () => {
  const pieces = excerptPieces([{ text: 'Prompt' }, { token: 'Code' }, { token: 'Attachment', text: 'notes.md' }]);
  const view = render(<RailTip at="16:18" pieces={pieces} legend={[
    { key: 'now', label: 'Current', active: false },
    { key: 'branch', label: 'Branch', active: true },
  ]} />);
  expect(view.getByText('16:18')).toBeTruthy();
  expect(view.container.querySelector('.nav-tip-text')?.textContent).toBe('Prompt Code Attachment notes.md');
  expect(Array.from(view.container.querySelectorAll('.nav-token'), item => item.textContent)).toEqual(['Code', 'Attachment']);
  expect(view.getByText('Branch').classList.contains('on')).toBe(true);
  expect(view.getByText('Current').querySelector('circle.ring')).toBeTruthy();
});

test('older history keeps its loading, retry and beginning states', () => {
  const retry = vi.fn();
  const view = render(<OlderHistory kind="loading" onRetry={retry} />);
  expect(view.getByText(t('pending.olderLoading'))).toBeTruthy();
  const lines = Array.from(view.container.querySelectorAll<HTMLElement>('.history-line'), line => line.style.width);
  expect(lines).toEqual(['42%', '62%', '35%', '78%', '54%']);
  view.rerender(<OlderHistory kind="failed" onRetry={retry} />);
  expect(view.getByText(t('pending.olderFailed'))).toBeTruthy();
  fireEvent.click(view.getByRole('button', { name: t('pending.retry') }));
  expect(retry).toHaveBeenCalledTimes(1);
  view.rerender(<OlderHistory kind="start" onRetry={retry} />);
  expect(view.getByText(t('pending.olderStart'))).toBeTruthy();
  expect(view.queryByRole('button')).toBeNull();
});

test('system notices preserve closed details, timestamps and URL-only links', () => {
  const label = t('chat.system.teammateFrom', { from: 'core-B' });
  const body = 'PR: https://github.com/tekalu1/pleiad/pull/31\nD:\\dev\\a.md <unsafe>';
  const view = render(<SystemMessage label={label} at="16:18" body={body} />);
  expect(label).toContain('別のセッションからのメッセージ（core-B）');
  expect(view.getByText(label).closest('details')?.open).toBe(false);
  expect(view.getByText('16:18')).toBeTruthy();
  const links = view.getAllByRole('link', { hidden: true });
  expect(links.map(link => link.getAttribute('href'))).toEqual(['https://github.com/tekalu1/pleiad/pull/31']);
  expect(view.container.querySelector('.sys-body')?.textContent).toBe(body);
});

const contextInfo = {
  usage: { usedTokens: 60000, windowTokens: 200000 },
  auto: { enabled: true },
  compact: true,
};

test('context usage shows one graph against the compaction line, the model length and scheduled compaction', () => {
  const view = render(<ContextUsage info={{ ...contextInfo, scheduled: '12:34' }} />);
  const bars = () => view.queryAllByRole('img');
  // 線を選んでいなければ、分母はモデルの長さ（200k）。グラフは 1 本で、モデルの長さは 1 行で添える
  expect(bars()).toHaveLength(1);
  expect(bars()[0].querySelector('i')?.style.width).toBe('30%');
  expect(view.getByText(t('composer.context.modelLength', { value: '200k' }))).toBeTruthy();
  expect(view.getByText(t('compaction.scheduled', { time: '12:34' }))).toBeTruthy();
  view.rerender(<ContextUsage info={{ ...contextInfo, usage: null }} />);
  expect(bars()).toHaveLength(0);
  expect(view.getAllByText(t('usage.unknown'))).toHaveLength(1);
  view.rerender(<ContextUsage info={{ ...contextInfo, session: { autoCompactionOff: true } }} />);
  expect(bars()).toHaveLength(1);
  expect(view.getByText(t('compaction.autoOff'))).toBeTruthy();
});

test('context usage graph uses the selected line (and the bot default of 500k) as its denominator', () => {
  const usage = { usedTokens: 100000, windowTokens: 1000000 };
  const view = render(<ContextUsage info={{ ...contextInfo, usage, session: { contextLimit: 400000 } }} />);
  expect(view.queryAllByRole('img')[0].querySelector('i')?.style.width).toBe('25%');
  expect(view.getByText(t('composer.context.modelLength', { value: '1M' }))).toBeTruthy();
  view.rerender(<ContextUsage info={{ ...contextInfo, usage, session: { bot: { id: 'b' } } }} />);
  expect(view.queryAllByRole('img')[0].querySelector('i')?.style.width).toBe('20%');
  // 選んだ線がモデルの長さより長ければ、モデルの長さまで
  view.rerender(<ContextUsage info={{ ...contextInfo, usage: { usedTokens: 100000, windowTokens: 200000 }, session: { contextLimit: 900000 } }} />);
  expect(view.queryAllByRole('img')[0].querySelector('i')?.style.width).toBe('50%');
});

test.each([200000, 220000])('compaction graph caps the rate at 100%% with %i used tokens', usedTokens => {
  const info = { ...contextInfo, usage: { ...contextInfo.usage, usedTokens } };
  const view = render(<ContextUsage info={info} />);
  const graph = view.getByText(t('compaction.contextUsage')).parentElement!;
  const bar = graph.querySelector('[role="img"]')!;
  expect(graph.querySelector('.value')?.textContent).toBe('100%');
  expect(bar.querySelector('i')?.style.width).toBe('100%');
  expect(bar.getAttribute('aria-label')).toBe(t('compaction.meterLabel', {
    rate: 100, used: fmt.number(usedTokens), window: fmt.number(200000),
  }));
  expect(graph.querySelectorAll('small')).toHaveLength(1);
});

test('compaction graph shows the remaining token even when the rate rounds to 100%', () => {
  const info = { ...contextInfo, session: { contextLimit: 200000 }, usage: { usedTokens: 199999, windowTokens: 300000 } };
  const view = render(<ContextUsage info={info} />);
  expect(view.getByText(t('compaction.remaining', { tokens: fmt.number(1) }))).toBeTruthy();
});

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

test('a long message can reveal hidden text and replace its fold controls when the body changes', async () => {
  registerFoldControls(createRoot);
  const long = Array.from({ length: 15 }, (_, i) => `Paragraph ${i + 1}`).join('\n\n');
  const view = render(<UserMessageBody text={long} />);
  const toggle = await view.findByRole('button', { name: t('chat.message.showMore') });
  const rest = document.getElementById(toggle.getAttribute('aria-controls')!)!;
  expect(rest.inert).toBe(true);
  act(() => { expect(revealFold(rest.querySelector('p'))).toBe(true); });
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  expect(rest.inert).toBe(false);
  fireEvent.click(toggle);
  expect(rest.inert).toBe(true);

  await act(async () => { view.rerender(<UserMessageBody text="Short message" />); });
  expect(view.queryByRole('button')).toBeNull();
  expect(view.getByText('Short message').closest('.fold')).toBeNull();
});

test('live thinking flushes its latest text on close and stays expanded', () => {
  const { container: thread } = render(<div />);
  const history = createHistoryBodies(thread, () => createRoot(document.createDocumentFragment()));
  const turn = createLiveTurn({
    thread, projectTool: history, aiMsg: () => document.createElement('div'),
    placeRow: (node: HTMLElement) => thread.append(node), nextSeq: () => 1,
  });
  try {
    turn.appendThinking('One');
    const live = thread.querySelector('details')!;
    expect(live.className).toBe('think live');
    expect(live.open).toBe(false);
    expect(live.querySelector('summary')?.textContent).toBe(ACTIVITY_LABEL.thinking);
    live.open = true;
    turn.appendThinking(' two');
    turn.closeThink();
    expect(turn.hasThinking).toBe(false);
    expect(live.open).toBe(true);
    expect(live.className).toBe('think');
    expect(live.querySelector('.think-body')?.textContent).toBe('One two');
    const stored = turn.thinkFromText('One two');
    thread.append(stored);
    history.commit();
    expect(stored.open).toBe(false);
    expect(stored.innerHTML).toBe(live.innerHTML);
  } finally {
    history.dispose();
  }
});

test('an interruption updates the last stored row and keeps limit details together', () => {
  const { container: thread } = render(<div className="m user" />);
  const history = createHistoryBodies(thread, () => createRoot(document.createDocumentFragment()));
  const { systemHistoryNode } = createMessageRows({ historyBodies: history });
  const row = systemHistoryNode({ kind: 'interrupt', at: new Date().toISOString() }, true);
  thread.append(row);
  const interrupt = createClientInterrupt({
    thread, historyBodies: history, state: { current: null, sessions: [] }, conversationRows: testRows({ current: null, sessions: [] }),
    capsOf: () => ({ accounts: true }), accountLabel: () => 'Account A',
    append: (node: HTMLElement) => thread.append(node),
  });
  try {
    interrupt.paintInterruptLine({ reason: 'limit', at: Date.now(), backend: 'fake', window: 'five_hour' });
    history.commit();
    expect(thread.querySelectorAll('[data-interrupted]')).toHaveLength(1);
    expect(thread.querySelector('[data-interrupted="limit"]')).toBe(row);
    expect(row.querySelector('.limit-interrupt-head')?.textContent).toContain('Account A');
    expect(row.querySelector('.limit-interrupt-sub')?.textContent).toBe(t('interrupt.limitResetUnknown'));
    interrupt.paintInterruptLine({ reason: 'update', at: Date.now() });
    expect(thread.querySelector('[data-interrupted="update"]')).toBe(row);
    expect(row.querySelector('.limit-interrupt-sub')).toBeNull();
    expect(row.textContent).toContain(interruptLineText({ reason: 'update' }));
  } finally {
    history.dispose();
  }
});

test('live and stored messages use the same attachment list trigger', () => {
  const attachments = [{ kind: 'file', path: 'D:/docs/note.txt', caption: 'Note' }];
  const openList = vi.fn();
  const view = render(<div className="body" />);
  const body = view.container.firstElementChild;
  const history = createHistoryBodies(view.container, () => createRoot(document.createDocumentFragment()));
  try {
    history.attachmentControl(view.container, body, { attachments: [], openList }, false);
    expect(view.container.querySelector('.msg-tools')).toBeNull();
    history.attachmentControl(view.container, body, { attachments, openList }, false);
    history.attachmentControl(view.container, null, { attachments, openList }, true);
    const label = t('chat.attachList.openList', { count: 1, n: 1 });
    expect(view.getAllByRole('button', { name: label })).toHaveLength(1);
    history.commit();
    const buttons = view.getAllByRole('button', { name: label });
    expect(buttons).toHaveLength(2);
    expect(body?.nextElementSibling?.firstElementChild).toBe(buttons[0]);
    for (const button of buttons) {
      expect(button.textContent).toBe('1▾');
      expect(button.title).toBe(label);
      fireEvent.click(button);
      expect(openList).toHaveBeenLastCalledWith(button, attachments.map(attachmentListItem));
    }
  } finally {
    history.dispose();
  }
});

test('the compaction boundary shows the token change, summary and failure retry', () => {
  const retry = vi.fn();
  const entry = { phase: 'complete', trigger: 'manual', beforeTokens: 9500, afterTokens: 2200, summary: '<summary>' } as const;
  const view = render(<CompactionBoundaryContents entry={entry} retry={retry} open />);
  expect(view.getByText(t('compaction.done'))).toBeTruthy();
  expect(view.getByText(t('compaction.tokenChange', { before: '10k', after: '2k' }))).toBeTruthy();
  expect(view.getByText('<summary>').closest('details')?.open).toBe(true);
  const failed = { phase: 'failed', reason: 'Timed out' } as const;
  view.rerender(<CompactionBoundaryContents entry={failed} retry={retry} />);
  expect(view.getByText(t('compaction.failed'))).toBeTruthy();
  expect(view.getByText('Timed out')).toBeTruthy();
  fireEvent.click(view.getByRole('button', { name: t('compaction.retry') }));
  expect(retry).toHaveBeenCalledTimes(1);
});

test('the compaction boundary fetches a summary that the open reply left out only when it is opened', async () => {
  const fetchMock = vi.fn(async () => ({ ok: true, text: async () => 'the summary body' }));
  vi.stubGlobal('fetch', fetchMock);
  try {
    const entry = { id: 'boundary-lazy', phase: 'complete', trigger: 'auto', hasSummary: true } as const;
    const view = render(<CompactionBoundaryContents entry={entry} sessionId="session-lazy" />);
    // 閉じている間は取らない（開く返答に本文は無い）。待ちの文字は出さない
    expect(fetchMock).not.toHaveBeenCalled();
    const details = view.getByText(t('compaction.showSummary')).closest('details') as HTMLDetailsElement;
    expect(details.querySelector('.summary-body')).toBeNull();
    details.open = true;
    fireEvent(details, new Event('toggle'));
    expect(await view.findByText('the summary body')).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((fetchMock.mock.calls[0] as unknown[])[0]).toBe('/compaction-summary?sessionId=session-lazy&id=boundary-lazy');
    // 描き直し（開いたまま作り直す）でも同じ区切りは取り直さない
    view.unmount();
    const again = render(<CompactionBoundaryContents entry={entry} sessionId="session-lazy" open />);
    expect(await again.findByText('the summary body')).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  } finally {
    vi.unstubAllGlobals();
  }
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
  const view = render(<ChromeWaitContents wait={wait} host="desk" online={false} now={0} skip={skip} />);
  expect(view.container.querySelector('.cw-body')).toEqual(old.body);
  fireEvent.click(view.getByRole('button'));
  expect(skip).not.toHaveBeenCalled();
  view.rerender(<ChromeWaitContents wait={wait} host="desk" online now={0} skip={skip} />);
  fireEvent.click(view.getByRole('button'));
  expect(skip).toHaveBeenCalledTimes(1);
});

test('host approval points to the child conversation only on desktop with a details button', () => {
  const props = { title: 'Approval', host: 'PC', openDetail: vi.fn() };
  const view = render(<HostApprovalNotice {...props} client="desktop" />);
  expect(view.getByText(/子の会話を開いて/)).toBeTruthy();
  fireEvent.click(view.getByRole('button', { name: '詳細を見る' }));
  expect(props.openDetail).toHaveBeenCalledOnce();
  view.rerender(<HostApprovalNotice {...props} client="desktop" openDetail={undefined} />);
  expect(view.queryByText(/詳細を見る/)).toBeNull();
  view.rerender(<HostApprovalNotice {...props} client="browser" />);
  expect(view.getByText(/ホストで開く/)).toBeTruthy();
  view.rerender(<HostApprovalNotice {...props} client="mobile" />);
  expect(view.getByText(t('chat.approval.relay.hostOnly'))).toBeTruthy();
});

test('approval sends edited input and opens the settled input by keyboard', () => {
  const decide = vi.fn();
  const props = { title: 'Read file', tool: 'Read', input: { path: 'report' }, canAlways: true, decide, editableText: 'report' };
  const view = render(<PermissionCard {...props} />);
  expect(view.container.querySelector('.card-head .tool')?.textContent).toBe('Read');
  const editor = view.getByLabelText(t('chat.approval.editInput'));
  fireEvent.change(editor, { target: { value: 'updated' } });
  fireEvent.click(view.getByRole('button', { name: t('chat.approval.always') }));
  expect(decide).toHaveBeenCalledWith({ allow: true, always: true, editedInput: 'updated' });
  fireEvent.click(view.getByRole('button', { name: t('chat.approval.deny') }));
  expect(decide).toHaveBeenLastCalledWith({ allow: false, always: false });
  const settled = `${t('chat.approval.allowedAlways')} · 12:00`;
  view.rerender(<PermissionCard {...props} settled={settled} target="report" />);
  expect(view.container.querySelector('.card-head .res')?.textContent).toBe(settled);
  expect(view.container.querySelector('.card-head .sum')?.textContent).toBe('report');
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
  const presentation = createHistoryBodies(view.container, () => createRoot(document.createElement('div')));
  const row = mountSecretRequest({ secretRequest: request }, {
    actions: createHistoryActions(cmd), formatTime: () => '12:34', project: presentation.secretRequest,
    place: (element: HTMLElement) => view.container.append(element),
    track: (_event: unknown, _row: unknown, _sending: unknown, _collapse: unknown, outcomeText: unknown) => outcomeText,
  });
  try {
    fireEvent.change(view.getByLabelText(t('secrets.fields.password')), { target: { value: 'example-password' } });
    fireEvent.click(view.getByRole('button', { name: t('chat.secretRequest.save') }));
    await waitFor(() => expect(row.classList.contains('done')).toBe(true));
    expect(cmd).toHaveBeenCalledExactlyOnceWith('invoke', { op: 'secrets.answerRequest', args: {
      requestId: 'request', username: 'test', password: 'example-password',
    } });
    expect(view.container.querySelector('input')).toBeNull();
  } finally {
    presentation.dispose();
    row.remove();
  }
});

test('waiting approvals apply once per host revision and settle all copies except a submitting card', () => {
  const change = vi.fn();
  const approvals = createHistoryApprovals({ onChange: change, canPrune: () => false });
  approvals.connect('host');
  const card = { id: 'permission', sessionId: 'child' };
  const snapshot = { type: 'waitingCards', hostInstance: 'host', revision: 1, cards: [card] };
  expect(approvals.apply(snapshot)).toBe(true);
  expect(approvals.forSession('parent')).toEqual([]);
  expect(approvals.forSession('child')).toEqual([card]);
  const fold = vi.fn(), pendingFold = vi.fn();
  approvals.open.add(card.id, { el: document.createElement('div'), sending: () => false, fold });
  approvals.open.add(card.id, { el: document.createElement('div'), sending: () => true, fold: pendingFold });
  approvals.disconnect();
  expect(approvals.ready).toBe(false);
  expect(approvals.apply(snapshot)).toBe(false);
  expect(approvals.ready).toBe(true);
  expect(change).toHaveBeenCalledTimes(1);
  expect(approvals.apply({ ...snapshot, revision: 2, cards: [], resolutions: [{ id: card.id, by: 'host', allow: true }] })).toBe(true);
  expect(fold).toHaveBeenCalledExactlyOnceWith({ by: 'host', allow: true, peer: undefined });
  expect(pendingFold).not.toHaveBeenCalled();
  expect(approvals.apply(snapshot)).toBe(false);
  approvals.dispose();
  expect(pendingFold).toHaveBeenCalledExactlyOnceWith({ by: null });
});

test('main, child and Channels tool projections have separate lifetimes even with the same call ID', () => {
  const view = render(<><section /><section /><section /></>);
  const surfaces = [...view.container.querySelectorAll('section')];
  const projections = surfaces.map(surface =>
    createHistoryBodies(surface, () => createRoot(document.createElement('div'))));
  try {
    const call = { id: 'same', name: 'Bash', input: { command: 'echo original' } };
    const main = renderToolCall(call.name, call.input, { id: call.id, projectTool: projections[0] });
    const child = renderToolCall(call.name, call.input, { id: call.id, projectTool: projections[1] });
    const { nodes: [channel] } = toolNodes([{ ...call, result: { text: 'channel result' } }], { projectTool: projections[2] });
    surfaces[0].append(main);
    surfaces[1].append(child);
    surfaces[2].append(channel);
    applyToolResult(main, { text: 'main result' });
    projections[1].dispose();
    expect(child.querySelector('.tc-label')).toBeNull();
    expect(main.textContent).toContain('main result');
    // Channels の行は閉じている間は結果の文を描かない。子の投影を捨てた後でも、開けば Channels の投影で描ける
    expect(channel.textContent).not.toContain('channel result');
    (channel as HTMLElement & { paintDeferredBody(): void }).paintDeferredBody();
    expect(channel.textContent).toContain('channel result');
  } finally {
    for (const projection of projections) projection.dispose();
  }
});

test('question sends selections and free text without losing multiple choices', () => {
  const answer = vi.fn();
  const questions = [
    { question: 'Choose', multiSelect: true, options: [{ label: 'One', value: 'one' }, { label: 'Two', value: 'two' }] },
  ];
  const view = render(<QuestionCard answer={answer} questions={questions} />);
  expect(view.getByRole('button', { name: t('chat.ask.answer') })).toHaveProperty('disabled', true);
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

test('the auth failure of another host shows only the sign-in-on-the-host sentence, with no button of this PC', () => {
  for (const auth of [{ mode: 'cli' }, { mode: 'account', name: 'A' }, { mode: 'token' }] as const) {
    const view = render(<AuthFailureContents auth={auth} agent="Agent" elsewhere phase="expired"
      login={vi.fn()} cancel={vi.fn()} resend={vi.fn()} reissue={vi.fn()} />);
    expect(view.getByText(t('remote.loginOnHost'))).toBeTruthy();
    expect(view.queryAllByRole('button')).toHaveLength(0);
    view.unmount();
  }
});

test('presented content waits for visibility, retries a failed fetch, and stops observing when removed', async () => {
  const observed = new Set<Element>();
  let intersect: (entries: { target: Element; isIntersecting: boolean }[]) => void = () => {};
  class Observer {
    constructor(callback: typeof intersect) { intersect = callback; }
    observe(target: Element) { observed.add(target); }
    unobserve(target: Element) { observed.delete(target); }
  }
  const fetchBody = vi.fn().mockResolvedValueOnce(new Response('', { status: 500 }))
    .mockResolvedValueOnce(new Response('Recovered source'));
  vi.stubGlobal('IntersectionObserver', Observer);
  vi.stubGlobal('fetch', fetchBody);
  const event = { kind: 'text', caption: 'Saved output', lazy: { sessionId: 'present-test', i: 1, content: 16 } };
  const card = document.createElement('figure');
  try {
    const previous = render(<PresentContents event={event} card={card} />);
    const [removed] = observed;
    expect(removed).toBeTruthy();
    previous.unmount();
    expect(observed.size).toBe(0);
    intersect([{ target: removed, isIntersecting: true }]);
    expect(fetchBody).not.toHaveBeenCalled();

    const view = render(<PresentContents event={event} card={card} />);
    const [visible] = observed;
    act(() => intersect([{ target: visible, isIntersecting: true }]));
    const retry = await view.findByRole('button', { name: t('timeline.present.bodyFailed') });
    view.rerender(<PresentContents event={{ ...event }} card={card} />);
    fireEvent.click(retry);
    await view.findByText('Recovered source');
    expect(fetchBody).toHaveBeenCalledTimes(2);
  } finally {
    vi.unstubAllGlobals();
  }
});

test('many large originals stay as a name, a size and buttons, fetching no body until one is pressed', async () => {
  // jsdom has no IntersectionObserver: every card counts as visible at once (web/present-lazy.mjs whenNear)
  const fetchBody = vi.fn(async () => new Response('Shown source'));
  vi.stubGlobal('fetch', fetchBody);
  const sha256 = 'a'.repeat(64);
  const original = (n: number, kind: string, file: Record<string, unknown>) => ({
    id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, kind, caption: `Large ${n}`, path: `D:/work/large-${n}`,
    lazy: { sessionId: 'present-test' }, by: 'human',
    file: { name: `large-${n}`, sha256, store: 'upload', mtimeMs: 1, ...file },
  });
  const clickLink = vi.spyOn(HTMLAnchorElement.prototype, 'click');
  const large = [
    ...Array.from({ length: 8 }, (_, n) => original(n, 'image', { type: 'image', mime: 'image/png', size: 400_000_000, pixels: { width: 20000, height: 20000 } })),
    ...Array.from({ length: 8 }, (_, n) => original(10 + n, 'text', { type: 'text', mime: 'text/plain', size: 9 * 1024 * 1024 })),
    original(30, 'visualization', { type: 'html', mime: 'text/html', size: 500_000_001, store: 'path', tooLarge: true }),
    original(31, 'file', { type: 'pdf', mime: 'application/pdf', size: 499_999_999, store: 'path' }),
  ];
  try {
    const views = large.map(event => render(<PresentContents event={event} card={document.createElement('figure')} />));
    expect(fetchBody).not.toHaveBeenCalled();
    expect(document.querySelectorAll('img[src], iframe').length).toBe(0);
    expect(views[0].container.textContent).toContain('large-0');
    expect(views[0].container.textContent).toContain('400 MB');
    // Over the limit is rounded up, so 500,000,001 bytes never reads as the 500 MB limit itself
    expect(views[16].container.textContent).toContain('500.1 MB');
    expect(within(views[16].container).queryByRole('button', { name: t('timeline.present.preview') })).toBeNull();
    expect(within(views[16].container).getByRole('button', { name: t('timeline.present.save') })).toBeTruthy();
    // A PDF is never drawn in the timeline: a row with a preview button, nothing fetched
    expect(within(views[17].container).getByRole('button', { name: t('timeline.present.preview') })).toBeTruthy();
    // Save starts the browser download of the original (shared download() in web/file-actions.mjs), fetching nothing itself
    const saved: { href: string | null, name: string, inPage: boolean }[] = [];
    clickLink.mockImplementation(function (this: HTMLAnchorElement) {
      saved.push({ href: this.getAttribute('href'), name: this.download, inPage: document.body.contains(this) });
    });
    fireEvent.click(within(views[16].container).getByRole('button', { name: t('timeline.present.save') }));
    await waitFor(() => expect(saved).toEqual([{
      href: `/local-file?${new URLSearchParams({ path: 'D:/work/large-30', download: '1', sessionId: 'present-test' })}`, name: 'large-30', inPage: true,
    }]));
    expect(document.querySelectorAll('a[download]').length).toBe(0);
    expect(fetchBody).not.toHaveBeenCalled();

    // The preview button opens the preview first, and only then is the original read
    fireEvent.click(within(views[8].container).getAllByRole('button', { name: t('timeline.present.preview') })[0]);
    await waitFor(() => expect(document.body.textContent).toContain('Shown source'));
    expect(fetchBody).toHaveBeenCalledTimes(1);
    expect(String((fetchBody.mock.calls[0] as unknown[])[0])).toBe(`/present-body?sessionId=present-test&id=${large[8].id}`);

    // Small originals keep the previous look: a text original is read as text, a binary host file is the omitted note
    const small = render(<PresentContents event={original(40, 'text', { type: 'text', mime: 'text/plain', size: 64 })}
      card={document.createElement('figure')} />);
    await small.findByText('Shown source');
    const binary = render(<PresentContents event={original(41, 'file', { type: 'other', mime: 'application/zip', size: 64, store: 'path' })}
      card={document.createElement('figure')} />);
    expect(binary.getByText(t('timeline.present.truncated'))).toBeTruthy();
    // A large attachment whose record keeps the text excerpt shows the excerpt as before, without a button or a fetch
    const excerpt = render(<PresentContents event={{ ...original(42, 'file', { type: 'text', mime: 'text/plain', size: 400_000_000 }), content: 'Kept excerpt' }}
      card={document.createElement('figure')} />);
    await excerpt.findByText('Kept excerpt');
    expect(within(excerpt.container).queryByRole('button', { name: t('timeline.present.preview') })).toBeNull();
    expect(fetchBody).toHaveBeenCalledTimes(2);
  } finally {
    clickLink.mockRestore();
    vi.unstubAllGlobals();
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

test('tool rows retain input controls and keyboard focus when a result arrives', () => {
  const input = { file_path: 'D:/docs/note.txt', offset: 0, extra: { enabled: true }, omitted: null };
  const thread = document.createElement('main');
  document.body.append(thread);
  const projectTool = createHistoryBodies(thread, () => createRoot(document.createDocumentFragment()));
  try {
    const row = renderToolCall('Read', input, { open: true, projectTool, deferred: true });
    thread.append(row);
    projectTool.commit();
    const main = row.querySelector<HTMLButtonElement>('[role="tab"][data-tab-key="main"]')!;
    const selected = row.querySelector<HTMLButtonElement>('[role="tab"][data-tab-key="input"]')!;
    expect(row.querySelector('.tc-kv')?.textContent).toContain('offset0');
    const raw = row.querySelector<HTMLDetailsElement>('.tc-json')!;
    raw.open = true;
    main.focus();
    fireEvent.keyDown(main, { key: 'ArrowRight' });
    applyToolResult(row, { text: 'file contents' });
    expect(document.activeElement).toBe(selected);
    expect(selected.getAttribute('aria-selected')).toBe('true');
    expect(row.querySelector('.tc-json')).toBe(raw);
    expect(raw.open).toBe(true);
    expect(row.querySelector('.tc-pane-main')?.textContent).toContain('file contents');
  } finally {
    projectTool.dispose();
    thread.remove();
  }
});

test('deferred tool rows paint the closed card body only when it opens', () => {
  const thread = document.createElement('main');
  document.body.append(thread);
  const projectTool = createHistoryBodies(thread, () => createRoot(document.createDocumentFragment()));
  try {
    const row = renderToolCall('Bash', { command: 'printenv' }, { id: 'deferred', projectTool, deferred: true, deferInput: true });
    thread.append(row);
    applyToolResult(row, { text: 'first line' });
    projectTool.commit();
    const fold = row.querySelector<HTMLDetailsElement>('.tc-details')!;
    expect(fold.open).toBe(false);
    expect(row.querySelector('.tc-input')).toBeNull();
    expect(row.querySelector('.tc-term')).toBeNull();
    fold.open = true;
    fold.dispatchEvent(new Event('toggle'));
    expect(row.querySelector('.tc-input')?.textContent).toContain('printenv');
    expect(row.querySelector('.tc-term')?.textContent).toContain('first line');

    // 取り置きの筋を使わない行（今までどおり）は、閉じたままでも中身を描く
    const eager = renderToolCall('Read', { file_path: 'note.txt' }, { id: 'eager', projectTool, deferred: true });
    thread.append(eager);
    projectTool.commit();
    expect(eager.querySelector('.tc-input')?.textContent).toContain('note.txt');

    // 会話内検索のために、折りたたみを開かずに中身だけ描ける
    const revealed = renderToolCall('Bash', { command: 'ls' }, { id: 'revealed', projectTool, deferred: true, deferInput: true });
    thread.append(revealed);
    applyToolResult(revealed, { text: 'a.txt' });
    projectTool.commit();
    revealed.paintDeferredBody();
    expect(revealed.querySelector('.tc-input')?.textContent).toContain('ls');
    expect(revealed.querySelector<HTMLDetailsElement>('.tc-details')?.open).toBe(false);
  } finally {
    projectTool.dispose();
    thread.remove();
  }
});

test('a live tool row whose body waits for opening shows the input and the result that arrived while closed', () => {
  const thread = document.createElement('main');
  document.body.append(thread);
  const projectTool = createHistoryBodies(thread, () => createRoot(document.createDocumentFragment()));
  const open = (row: HTMLElement) => {
    const fold = row.querySelector<HTMLDetailsElement>('.tc-details')!;
    fold.open = true;
    fold.dispatchEvent(new Event('toggle'));
  };
  // web/conversation-view.mjs の tool.start と同じ呼び方（deferred なし）
  const live = (name: string, input: object, id: string) => {
    const row = renderToolCall(name, input, { id, projectTool, deferInput: true });
    thread.append(row);
    return row;
  };
  try {
    const shell = live('Bash', { command: 'printenv' }, 'shell');
    const edit = live('Edit', { file_path: 'note.txt', old_string: 'before text', new_string: 'after text' }, 'edit');
    const failed = live('Read', { file_path: 'gone.txt' }, 'failed');
    const running = live('Bash', { command: 'sleep 9' }, 'running');
    applyToolResult(shell, { text: 'first line\nlast line' });
    applyToolResult(edit, { text: 'edited' });
    applyToolResult(failed, { text: 'no such file', isError: true });
    for (const row of [shell, edit, failed, running]) {
      expect(row.querySelector('.tc-pane'), row.dataset.id).toBeNull();
      expect(row.querySelector('.tc-term'), row.dataset.id).toBeNull();
    }
    expect(failed.classList.contains('tc-error')).toBe(true);

    open(shell);
    expect(shell.querySelector('.tc-input')?.textContent).toContain('printenv');
    expect(shell.querySelector('.tc-term')?.textContent).toContain('printenv');
    expect(shell.querySelector('.tc-term')?.textContent).toContain('last line');
    expect(shell.querySelector('.tc-output')?.textContent).toContain('first line');
    expect(shell.querySelector('[role="tab"][data-tab-key="main"]')?.getAttribute('aria-selected')).toBe('true');
    open(edit);
    expect(edit.querySelector('.tc-input')?.textContent).toContain('note.txt');
    expect(edit.querySelector('.tc-pane-main')?.textContent).toContain('before text');
    expect(edit.querySelector('.tc-pane-main')?.textContent).toContain('after text');
    open(failed);
    expect(failed.querySelector('.tc-input')?.textContent).toContain('gone.txt');
    expect(failed.querySelector('.tc-pane-main .tc-output')?.textContent).toContain('no such file');

    // 実行中に開いたカードは、そのまま結果を受け取る
    open(running);
    expect(running.querySelector('.tc-input')?.textContent).toContain('sleep 9');
    expect(running.querySelector('.tc-term')?.textContent).toContain('sleep 9');
    applyToolResult(running, { text: 'woke up' });
    expect(running.querySelector('.tc-term')?.textContent).toContain('woke up');
  } finally {
    projectTool.dispose();
    thread.remove();
  }
});

test('conversation search counts a deferred tool result from the row, before its card is opened', () => {
  const thread = document.createElement('div');
  const log = document.createElement('div');
  document.body.append(log, thread);
  const projectTool = createHistoryBodies(thread, () => createRoot(document.createDocumentFragment()));
  try {
    const row = document.createElement('div');
    row.className = 'mw';
    const bodyWrap = document.createElement('div');
    bodyWrap.className = 'mw-body';
    const ai = document.createElement('div');
    ai.className = 'm ai';
    const answer = document.createElement('div');
    answer.className = 'body';
    answer.textContent = 'まとめ';
    const card = renderToolCall('Bash', { command: 'grep needle' }, { id: 'search', projectTool, deferred: true, deferInput: true });
    applyToolResult(card, { text: 'the needle line' }, true);
    projectTool.commit();
    expect(card.querySelector('.tc-output')).toBeNull();
    ai.append(answer, card);
    bodyWrap.append(ai);
    row.append(bodyWrap);
    thread.append(row);

    let sheet: HTMLElement | null = null;
    vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} });
    const toc = createConversationToc({
      thread: () => thread, log,
      nav: { turns: () => [], turnInfo: () => ({ plain: '', pieces: [], at: '' }), currentIndex: () => -1, goTo() {}, scrollToRow() {}, onUpdate() {} },
      preview: { openPanel() {}, close() {}, panelOpen: () => false },
      narrow: { matches: true, addEventListener() {}, removeEventListener() {} },
      openSheet: (body: HTMLElement) => { sheet = body; return () => {}; },
      createRows: () => Object.assign(() => {}, { dispose() {} }),
    });
    try {
      toc.open();
      toc.carry('needle', { scope: 'tool' });
      expect(sheet?.querySelector('.toc-count')?.textContent).toContain('1');
      // 指した一致を印すために、中身を描いて数える（数は 1 のまま・行の文と描いた文で二重に数えない）
      expect(card.querySelector('.tc-output')?.textContent).toContain('the needle line');
    } finally {
      toc.dispose();
    }
  } finally {
    vi.unstubAllGlobals();
    projectTool.dispose();
    thread.remove();
    log.remove();
  }
});

test('worktree history shows the source, reservation and completed state with their actions', () => {
  const note = { id: 'tree', origin: 'D:/dev/project', conflicts: ['Other session'], count: 3 };
  const event = { kind: 'worktree', worktree: note } as const;
  const changeWorktree = vi.fn();
  const view = render(<TimelineEvent event={event} changeWorktree={changeWorktree} />);
  const row = view.container.firstElementChild!;
  expect(row.className).toBe('wt-line');
  expect(row.getAttribute('data-worktree-id')).toBe(note.id);
  expect(row.getAttribute('data-mode')).toBe('here');
  expect(row.querySelector('.wt-line-t')?.textContent).toBe('worktree で始めました（「Other session」ほか 2 件が作業中）');
  fireEvent.click(view.getByRole('button', { name: '元の場所に戻す' }));
  expect(changeWorktree).toHaveBeenCalledWith('back', note);
  view.rerender(<TimelineEvent event={event} worktreeMode="backing" changeWorktree={changeWorktree} />);
  expect(row.querySelector('.wt-line-t')?.textContent).toBe('次のターンから元の場所に戻します');
  fireEvent.click(view.getByRole('button', { name: 'もう一度 worktree で始める' }));
  expect(changeWorktree).toHaveBeenLastCalledWith('again', note);
  view.rerender(<TimelineEvent event={event} worktreeMode="back" changeWorktree={changeWorktree} />);
  expect(row.getAttribute('data-mode')).toBe('back');
  expect(row.querySelector('.wt-line-t')?.textContent).toBe('元の場所に戻しました');
  expect(view.getByRole('button', { name: 'もう一度 worktree で始める' })).toBeTruthy();
  expect(render(<TimelineEvent event={event} worktreeMode="back" />).container.firstElementChild?.getAttribute('data-mode')).toBe('back');
  view.rerender(<TimelineEvent event={{ kind: 'worktree', worktree: { id: 'empty' } }} />);
  expect(row.querySelector('.wt-line-t')?.textContent).toBe('worktree で始めました');
  view.rerender(<TimelineEvent event={{ kind: 'worktree' }} />);
  expect(view.container.firstElementChild?.outerHTML).toBe('<div class="wt-line"></div>');
});

test('the Chrome profile event names the agent and profile in the conversation', () => {
  const view = render(<TimelineEvent event={{ kind: 'chromeProfile', chromeProfile: { agent: 'Claude', name: '仕事', dir: 'Profile 1' } }} />);
  expect(view.container.firstElementChild?.className).toBe('cc-line');
  expect(view.container.textContent).toMatch(/Claude.*仕事/);
  expect(view.container.textContent).not.toContain('Profile 1');
  view.rerender(<TimelineEvent event={{ kind: 'chromeProfile', chromeProfile: { agent: 'Codex', dir: 'Profile 2' } }} />);
  expect(view.container.textContent).toMatch(/Codex.*Profile 2/);
});

test('Chrome download events show the outcome and only open completed files with a path', () => {
  const path = 'D:/docs/<b>.zip';
  const name = '<img src=x onerror=1>.zip';
  const openFile = vi.fn();
  const view = render(<TimelineEvent event={{ kind: 'chromeDownload', chromeDownload: { state: 'completed', name, path, size: 1024 } }} openFile={openFile} />);
  expect(view.container.firstElementChild?.className).toBe('cc-line');
  expect(view.container.textContent).toBe(`${name} をダウンロードしました · 1 KB`);
  expect(view.container.querySelector('img')).toBeNull();
  expect(view.container.querySelector('.cc-line-ic')?.getAttribute('aria-hidden')).toBe('true');
  const file = view.getByRole('button', { name });
  expect(file.getAttribute('type')).toBe('button');
  expect(file.getAttribute('data-file-path')).toBe(path);
  fireEvent.click(file);
  expect(openFile).toHaveBeenCalledWith(path);
  view.rerender(<TimelineEvent event={{ kind: 'chromeDownload', chromeDownload: { state: 'completed', name, size: 1024 } }} />);
  expect(view.container.textContent).toBe(`${name} をダウンロードしました · 1 KB`);
  expect(view.queryByRole('button')).toBeNull();
  view.rerender(<TimelineEvent event={{ kind: 'chromeDownload', chromeDownload: { state: 'failed', name } }} />);
  expect(view.container.textContent).toBe(`${name} をダウンロードできませんでした`);
  expect(view.queryByRole('button')).toBeNull();
  view.rerender(<TimelineEvent event={{ kind: 'chromeDownload', chromeDownload: { state: 'canceled', name } }} />);
  expect(view.container.textContent).toBe(`${name} のダウンロードを止めました`);
  expect(view.queryByRole('button')).toBeNull();
});

test('legacy HTML stays static and visualizations use an opaque sandbox', () => {
  const card = document.createElement('figure');
  const content = '<button onclick="this.textContent = 2">1</button>';
  const legacy = render(<PresentContents card={card} event={{ kind: 'html', content }} />);
  const visual = render(<PresentContents card={card} event={{ kind: 'visualization', content, caption: '比較' }} />);
  const oldFrame = legacy.container.querySelector('iframe')!;
  const frame = visual.container.querySelector('iframe')!;
  expect(oldFrame.getAttribute('sandbox')).toBe('');
  expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
  expect(frame.getAttribute('referrerpolicy')).toBe('no-referrer');
  expect(frame.srcdoc).toContain('connect-src https:');
});

test.each<TimelineEventData>([
  { kind: 'git' },
  { kind: 'settingsChange', settingsChange: { changes: [{ field: 'effort', from: 'medium', to: 'high' }] } },
  { kind: 'settingsChange', settingsChange: { changes: [{ field: 'backend', from: 'claude', to: 'codex' }] } },
])('timeline event matches the existing row (%j)', event => {
  const old = renderPresent(event);
  const screenshot = old.querySelector('img');
  if (screenshot) screenshot.setAttribute('loading', screenshot.loading);
  const view = render(<TimelineEvent event={event} screenshotUrl={screenshot?.getAttribute('src') ?? undefined} />);
  expect(view.container.firstChild).toEqual(old);
  if (event.kind === 'settingsChange' && event.settingsChange?.changes?.some(change => change.field === 'backend')) {
    fireEvent.click(view.container.querySelector('summary')!);
    const details = view.container.querySelector('details[open] dl')!;
    expect(details.querySelector('dd')?.textContent).toContain('ツールの入力と結果');
    expect(details.textContent).not.toMatch(/中断|止め/);
  }
});

test('browser handover displays a history line with the duration and a decorative icon', () => {
  const view = render(<TimelineEvent agent="Codex" event={{ kind: 'chromeHandover', chromeHandover: { seconds: 72 } }} />);
  const line = view.container.firstElementChild!;
  expect(line.className).toBe('cc-line');
  expect(line.textContent).toBe('あなたが引き継ぎ · AI に戻しました · 1 分 12 秒');
  expect(line.querySelector('.cc-line-ic')?.getAttribute('aria-hidden')).toBe('true');
  view.rerender(<TimelineEvent event={{ kind: 'chromeHandover' }} />);
  expect(line.textContent).toBe('あなたが引き継ぎ · AI に戻しました · 0 秒');
});

test('browser closure displays the actor and the authorized screenshot when present', () => {
  const path = 'D:/docs/last.png';
  const url = '/local-file?path=D%3A%2Fdocs%2Flast.png&sessionId=work';
  const view = render(<TimelineEvent agent="Codex" screenshotUrl={url} event={{ kind: 'chromeClosed', chromeClosed: { by: 'agent' }, path }} />);
  expect(view.container.textContent).toBe('Codex がウィンドウを閉じました');
  expect(view.getByRole('img').getAttribute('src')).toBe(url);
  view.rerender(<TimelineEvent event={{ kind: 'chromeClosed', chromeClosed: { by: 'human' } }} />);
  expect(view.container.textContent).toBe('Chrome のウィンドウが閉じました');
  expect(view.queryByRole('img')).toBeNull();
});

test('history actions keep the existing transport payloads and request options', async () => {
  const request = vi.fn().mockResolvedValue({ ok: true });
  const actions = createHistoryActions(request);
  await actions.decide('approval', { allow: true, always: true, editedInput: { path: 'new' }, scope: 'workspace' });
  await actions.answer('question', { Choice: ['one'] });
  await actions.saveSecret('secret', { name: 'Example', password: 'sample' });
  await actions.stopComputer('session');
  await actions.skipShell('session', 'run', false);
  await actions.cancelLogin('codex');
  expect(request.mock.calls).toEqual([
    ['resolvePermission', { id: 'approval', allow: true, always: true, editedInput: { path: 'new' }, scope: 'workspace' }],
    ['resolvePermission', { id: 'question', allow: true, answers: { Choice: ['one'] } }],
    ['invoke', { op: 'secrets.answerRequest', args: { requestId: 'secret', name: 'Example', password: 'sample' } }],
    ['computerStop', { sessionId: 'session' }],
    ['skipShell', { sessionId: 'session', runId: 'run', skip: false }],
    ['authCancel', { backend: 'codex' }],
  ]);
});

test('the timeline shows small originals in place and keeps only larger ones as a button row (one table of limits)', () => {
  const file = (type: string, size: number, extra: Record<string, unknown> = {}) => ({ file: { type, size, store: 'upload', ...extra } });
  const KB = 1024;
  expect(PRESENT_PRESS_BYTES).toEqual({ image: 512 * KB, html: 256 * KB, markdown: 64 * KB, code: 16 * KB, text: 16 * KB, table: 16 * KB });
  expect(PRESENT_PRESS_PIXELS).toBe(4_000_000);
  expect(pressReason(file('image', 512 * KB))).toBeNull();
  expect(pressReason(file('image', 512 * KB + 1))).toBe('size');
  expect(pressReason(file('image', 1000, { pixels: { width: 2000, height: 2000 } }))).toBeNull();
  expect(pressReason(file('image', 1000, { pixels: { width: 2001, height: 2000 } }))).toBe('size');
  expect(pressReason(file('html', 256 * KB))).toBeNull();
  expect(pressReason(file('html', 256 * KB + 1))).toBe('size');
  expect(pressReason(file('markdown', 64 * KB + 1))).toBe('size');
  expect(pressReason(file('code', 16 * KB))).toBeNull();
  expect(pressReason(file('code', 16 * KB + 1))).toBe('size');
  // Video and PDF are always a button; unknown size is a button; over 500 MB is save-only
  expect(pressReason(file('video', 10))).toBe('type');
  expect(pressReason(file('pdf', 10))).toBe('type');
  expect(pressReason({ file: { type: 'image', store: 'upload' } })).toBe('unknown');
  expect(pressReason(file('image', 500_000_001, { tooLarge: true }))).toBe('tooLarge');
  // A record without original information keeps today's look
  expect(pressReason({ kind: 'image', dataUri: 'data:image/png;base64,AA' })).toBeNull();
});

test('a small original is drawn in place with hover tools and opens the preview from the card', async () => {
  const fetchBody = vi.fn(async () => new Response('<p>Small page</p>'));
  vi.stubGlobal('fetch', fetchBody);
  try {
    const card = document.createElement('figure');
    const event = { id: '00000000-0000-4000-8000-000000000050', kind: 'html', caption: 'Small', path: 'D:/work/small.html', lazy: { sessionId: 'present-test' },
      file: { name: 'small.html', type: 'html', mime: 'text/html', size: 2000, store: 'upload', sha256: 'a'.repeat(64) } };
    const view = render(<PresentContents event={event} card={card} />);
    expect(card.classList.contains('present-inline')).toBe(true);
    expect(card.classList.contains('present-press')).toBe(false);
    const tools = view.container.querySelector('.present-hover-tools') as HTMLElement;
    expect(tools).toBeTruthy();
    expect(within(tools).getByRole('button', { name: t('timeline.present.openPreview') })).toBeTruthy();
    expect(within(tools).getByRole('button', { name: t('timeline.present.copy') })).toBeTruthy();
    fireEvent.click(view.container.querySelector('.present-body') as HTMLElement);
    await waitFor(() => expect(document.querySelector('dialog.present-preview-dialog')).toBeTruthy());
  } finally {
    vi.unstubAllGlobals();
  }
});

test('the hover tools put the comment entry between open and panel, and it asks the chat to open the modal with the comment tool', async () => {
  // メインの会話（#log）の返事の中だけに出る
  const log = document.body.appendChild(Object.assign(document.createElement('div'), { id: 'log' }));
  const card = log.appendChild(document.createElement('figure'));
  const event = { id: '00000000-0000-4000-8000-000000000051', kind: 'text', caption: 'Note', path: 'D:/work/note.md', content: '# Note\n\nbody',
    file: { name: 'note.md', type: 'markdown', mime: 'text/markdown', size: 20, store: 'path' } };
  const view = render(<PresentContents event={event} card={card} />);
  // 会話の外（子の会話・スレッド）に差し込まれたカードには出さない
  const outside = render(<PresentContents event={{ ...event, id: '00000000-0000-4000-8000-000000000052' }} card={document.createElement('figure')} />);
  expect(within(outside.container).queryByRole('button', { name: t('timeline.present.comment') })).toBeNull();
  outside.unmount();
  const names = [...view.container.querySelectorAll('.present-hover-tools button')].map(button => button.getAttribute('aria-label'));
  expect(names.slice(0, 3)).toEqual([t('timeline.present.openPreview'), t('timeline.present.comment'), t('timeline.present.openPanel')]);
  expect(card.dataset.chatWhat).toBe('doc');
  const seen: { what: string; text: string; tool: string }[] = [];
  document.addEventListener('pleiad-chat-preview', (e) => seen.push((e as CustomEvent).detail), { once: true });
  fireEvent.click(within(view.container.querySelector('.present-hover-tools') as HTMLElement).getByRole('button', { name: t('timeline.present.comment') }));
  await waitFor(() => expect(seen).toHaveLength(1));
  expect(seen[0]).toMatchObject({ what: 'doc', text: '# Note\n\nbody', tool: 'comment' });
  // 入口は #log の返事の中だけに CSS で出す。ここでは押しても右パネル・今のプレビューは開かない
  expect(document.querySelector('dialog.present-preview-dialog')).toBeNull();
  log.remove();
});

test('on a phone a present in a main reply opens the chat preview modal (with the bottom bar), not the present viewer', async () => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: true, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
  const log = document.body.appendChild(Object.assign(document.createElement('div'), { id: 'log' }));
  try {
    const event = { id: '00000000-0000-4000-8000-000000000053', kind: 'text', caption: 'Note', path: 'D:/work/note.md', content: '# Note\n\nbody',
      file: { name: 'note.md', type: 'markdown', mime: 'text/markdown', size: 20, store: 'path' } };
    const card = log.appendChild(document.createElement('figure'));
    const view = render(<PresentContents event={event} card={card} />);
    const seen: Record<string, unknown>[] = [];
    document.addEventListener('pleiad-chat-preview', (e) => seen.push((e as CustomEvent).detail), { once: true });
    fireEvent.click(view.container.querySelector('.present-body') as HTMLElement);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ what: 'doc', text: '# Note\n\nbody', caption: 'note.md' });
    expect(seen[0].tool).toBeUndefined();
    expect(document.querySelector('dialog.present-preview-dialog')).toBeNull();
    cleanup();
    // 会話の外（子の会話・スレッド）のカードは今までどおり提示の全画面で開く
    const outside = render(<PresentContents event={{ ...event, id: '00000000-0000-4000-8000-000000000054' }} card={document.createElement('figure')} />);
    fireEvent.click(outside.container.querySelector('.present-body') as HTMLElement);
    await waitFor(() => expect(document.querySelector('.present-mobile-viewer')).toBeTruthy());
  } finally {
    cleanup();
    log.remove();
    vi.unstubAllGlobals();
  }
});

// 「窓で開く」: PC 版では受け手（web/file-preview.mjs）がプレビューの窓で開き、モーダルは出さない。窓が開けなかったときだけモーダルへ戻す
test('a present card with a path opens the preview window when one can open, and falls back to the dialog when not', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('<p>Small page</p>')));
  const seen: string[] = [];
  let answer: boolean | null = true;
  const listener = (event: Event) => {
    const detail = (event as CustomEvent).detail as { path: string; handled?: Promise<boolean> };
    seen.push(detail.path);
    if (answer !== null) detail.handled = Promise.resolve(answer);
  };
  document.addEventListener('pleiad-present-window', listener);
  try {
    const event = { id: '00000000-0000-4000-8000-000000000051', kind: 'html', caption: 'Small', path: 'D:/work/small.html', lazy: { sessionId: 'present-test' },
      file: { name: 'small.html', type: 'html', mime: 'text/html', size: 2000, store: 'upload', sha256: 'a'.repeat(64) } };
    const open = () => fireEvent.click(render(<PresentContents event={event} card={document.createElement('figure')} />).container.querySelector('.present-body') as HTMLElement);
    open();
    await Promise.resolve(); await Promise.resolve();
    expect(seen).toEqual(['D:/work/small.html']);
    expect(document.querySelector('dialog.present-preview-dialog')).toBeNull();
    cleanup();
    answer = false;
    open();
    await waitFor(() => expect(document.querySelector('dialog.present-preview-dialog')).toBeTruthy());
  } finally {
    document.removeEventListener('pleiad-present-window', listener);
    vi.unstubAllGlobals();
  }
});

// 実データの記録はほぼ全部が file を持たない旧い形で、大きい本文・画像は lazy の印のまま届く（web/history-sync.mjs の stubPresent）
test('a record without file opens its lazy image, lazy text and plain small content in the preview', async () => {
  const bodies: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    bodies.push(String(url));
    return new Response(String(url).includes('field=content') ? '# Legacy heading\n\nLegacy body text' : 'image-bytes');
  }));
  const open = (event: Record<string, unknown>) => {
    const view = render(<PresentContents event={event} card={document.createElement('figure')} />);
    fireEvent.click(view.container.querySelector('.present-body') as HTMLElement);
    return view;
  };
  try {
    // A large image kept as lazy.dataUri: the preview reads /present-body?…&i=…&field=dataUri
    open({ kind: 'image', caption: 'Old image', lazy: { sessionId: 'present-test', i: 3, dataUri: 90_000 } });
    const image = await waitFor(() => {
      const found = document.querySelector('dialog.present-preview-dialog img.present-viewer-image') as HTMLImageElement | null;
      expect(found).toBeTruthy();
      return found!;
    });
    expect(image.getAttribute('src')).toContain('/present-body?sessionId=present-test&i=3&field=dataUri');
    expect(document.body.textContent).not.toContain(t('timeline.present.badImage'));
    cleanup();

    // A large text kept as lazy.content (a markdown note): the preview shows the body, not a blank
    open({ kind: 'text', caption: 'Old note', path: 'D:/work/old-note.md', lazy: { sessionId: 'present-test', i: 4, content: 90_000 } });
    await waitFor(() => expect(document.querySelector('dialog.present-preview-dialog')?.textContent).toContain('Legacy body text'));
    expect(bodies.some(url => url.startsWith('/present-body?sessionId=present-test&i=4&field=content'))).toBe(true);
    cleanup();

    // A large html kept as lazy.content
    open({ kind: 'html', caption: 'Old page', lazy: { sessionId: 'present-test', i: 5, content: 90_000 } });
    await waitFor(() => expect(document.querySelector('dialog.present-preview-dialog iframe.present-viewer-html')?.getAttribute('srcdoc')).toContain('Legacy body text'));
    cleanup();

    // Small content the record carries itself is used as it is, with nothing fetched for it
    bodies.length = 0;
    open({ kind: 'text', caption: 'Small note', content: 'Direct small text' });
    await waitFor(() => expect(document.querySelector('dialog.present-preview-dialog')?.textContent).toContain('Direct small text'));
    cleanup();
    open({ kind: 'image', caption: 'Small image', dataUri: 'data:image/png;base64,AAAA' });
    await waitFor(() => expect(document.querySelector('dialog.present-preview-dialog img.present-viewer-image')?.getAttribute('src')).toBe('data:image/png;base64,AAAA'));
    expect(bodies).toEqual([]);
  } finally {
    vi.unstubAllGlobals();
  }
});

// 「14:05 の回答の画像 1」の番号と開き直しは、本物の PresentCard の画像（.present-media の中）を数えられることが前提
test('an image present card is counted as an image of its reply and found again from the comment id', () => {
  const at = '2026-12-17T05:05:00.000Z';
  const log = document.body.appendChild(Object.assign(document.createElement('div'), { id: 'log' }));
  const message = log.appendChild(Object.assign(document.createElement('div'), { className: 'm' }));
  message.dataset.at = at;
  message.innerHTML = '<p><img class="md-img" id="md" src="data:image/png;base64,AA"></p>';
  const card = log.appendChild(document.createElement('figure'));
  const second = log.appendChild(document.createElement('figure'));
  const picture = (card: HTMLElement, id: string) => render(<PresentContents event={{ id, kind: 'image', caption: 'Photo', dataUri: 'data:image/png;base64,AAAA' }} card={card} />, { container: card });
  const first = picture(card, '00000000-0000-4000-8000-000000000070');
  const other = picture(second, '00000000-0000-4000-8000-000000000071');
  const imageOf = (view: ReturnType<typeof render>) => view.container.querySelector('.present-media > img') as HTMLImageElement;
  expect(imageOf(first)).toBeTruthy();
  // 本文の画像 → 1 枚目の提示 → 2 枚目の提示 の順で数える
  expect(chatRefOf(imageOf(first), 'image').id).toBe(`chat:${at}:image:2`);
  expect(chatRefOf(imageOf(other), 'image').id).toBe(`chat:${at}:image:3`);
  expect(findChatItem(`chat:${at}:image:1`)).toBe(document.getElementById('md'));
  expect(findChatItem(`chat:${at}:image:2`)).toBe(imageOf(first));
  expect(findChatItem(`chat:${at}:image:3`)).toBe(imageOf(other));
  // パスのある画像は数えない（パスで指す）
  const pathCard = log.appendChild(document.createElement('figure'));
  const withPath = render(<PresentContents event={{ id: '00000000-0000-4000-8000-000000000072', kind: 'image', caption: 'File', path: 'D:/work/a.png', dataUri: 'data:image/png;base64,AAAA' }} card={pathCard} />, { container: pathCard });
  expect(pathCard.querySelector('.present-media > img')?.getAttribute('data-file-path')).toBe('D:/work/a.png');
  expect(findChatItem(`chat:${at}:image:4`)).toBeNull();
  withPath.unmount();
  log.remove();
});

test('a visualization over the press limit keeps its frame and tools instead of a button-only row', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('<p>Large chart</p>')));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  try {
    const card = document.createElement('figure');
    const event = { id: '00000000-0000-4000-8000-000000000060', kind: 'visualization', caption: 'Large chart', path: 'D:/work/large-chart.html', lazy: { sessionId: 'present-test' },
      file: { name: 'large-chart.html', type: 'html', mime: 'text/html', size: 300_000, store: 'blob', sha256: 'b'.repeat(64) } };
    expect(pressReason(event)).toBe('size');
    const view = render(<PresentContents event={event} card={card} />);
    expect(card.classList.contains('present-press')).toBe(false);
    expect(card.classList.contains('present-managed')).toBe(true);
    expect(view.container.querySelector('.present-large-row')).toBeNull();
    expect(within(view.container).queryByRole('button', { name: t('timeline.present.preview') })).toBeNull();
    expect(view.container.querySelector('.present-hover-tools.visualize-tools')).toBeTruthy();
    expect(within(view.container).getByRole('button', { name: t('timeline.present.open') })).toBeTruthy();
    await waitFor(() => expect(view.container.querySelector('iframe')).toBeTruthy());
  } finally {
    vi.unstubAllGlobals();
  }
});

test('the button-only row is not a button itself: the preview button inside is the one control', () => {
  const card = document.createElement('figure');
  const event = { id: '00000000-0000-4000-8000-000000000061', kind: 'text', caption: 'Big log', lazy: { sessionId: 'present-test' },
    file: { name: 'big.log', type: 'text', mime: 'text/plain', size: 400_000, store: 'upload', sha256: 'c'.repeat(64) } };
  const view = render(<PresentContents event={event} card={card} />);
  const row = view.container.querySelector('.present-large-row') as HTMLElement;
  expect(row).toBeTruthy();
  expect(row.getAttribute('role')).toBeNull();
  expect(row.getAttribute('tabindex')).toBeNull();
  const buttons = within(row).getAllByRole('button', { name: t('timeline.present.preview') });
  expect(buttons).toHaveLength(1);
  expect(buttons[0].tagName).toBe('BUTTON');
  fireEvent.click(buttons[0]);
  expect(document.querySelector('dialog.present-preview-dialog')).toBeTruthy();
});

test('the phone full screen scrolls long text vertically and keeps pinch and pull-to-close for images only', async () => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: true, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
  vi.stubGlobal('fetch', vi.fn(async () => new Response('Long body line')));
  const open = (event: Record<string, unknown>) => {
    const view = render(<PresentContents event={event} card={document.createElement('figure')} />);
    fireEvent.click(view.container.querySelector('.present-body') as HTMLElement);
  };
  const stage = () => document.querySelector('.present-mobile-viewer .present-mobile-stage') as HTMLElement;
  try {
    open({ kind: 'text', caption: 'Long text', content: 'Long body line' });
    await waitFor(() => expect(stage()).toBeTruthy());
    expect(stage().classList.contains('scroll')).toBe(true);
    // The finger is left to the page's vertical scrolling: touchmove is not cancelled
    expect(fireEvent.touchMove(stage(), { touches: [{ clientX: 10, clientY: 40 }] })).toBe(true);
    cleanup();

    open({ kind: 'image', caption: 'Photo', dataUri: 'data:image/png;base64,AAAA' });
    await waitFor(() => expect(stage()).toBeTruthy());
    expect(stage().classList.contains('scroll')).toBe(false);
    expect(fireEvent.touchMove(stage(), { touches: [{ clientX: 10, clientY: 40 }] })).toBe(false);
  } finally {
    vi.unstubAllGlobals();
  }
});

test('a visualization gets the same hover tools but no widen button and does not open on press', () => {
  const card = document.createElement('figure');
  const event = { kind: 'visualization', caption: 'Chart', content: '<p>chart</p>', path: 'D:/work/chart.html' };
  const view = render(<PresentContents event={event} card={card} />);
  expect(view.container.querySelector('.visualize-widen')).toBeNull();
  expect(view.container.querySelector('.present-hover-tools.visualize-tools')).toBeTruthy();
  fireEvent.click(view.container.querySelector('.present-body') as HTMLElement);
  expect(document.querySelector('dialog.present-preview-dialog')).toBeNull();
});
