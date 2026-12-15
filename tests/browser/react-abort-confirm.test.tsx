// @vitest-environment jsdom
// 入力欄の「中断」: 押してすぐ止めず、確かめてから止める（チャットの入力欄 = web/interrupt.mjs、スレッドの入力欄 = react-thread-composer.test.tsx）
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import en from '../../web/locales/en/ui.json';
import ja from '../../web/locales/ja/ui.json';
import { liveDelegatedCount } from '../../web/background-model.mjs';
import { t } from '../../web/i18n.mjs';
import { createClientInterrupt } from '../../web/interrupt.mjs';
import { ACTIVITY_LABEL, createLiveTurn } from '../../web/live-turn.mjs';
import { createAbortConfirmation } from '../../web/ui/patterns/AbortConfirm';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;

type Loose = Record<string, any>;

// jsdom では辞書を読めず t() がキーを返す。この試験だけ、日本語の辞書から文を引く（{{count}} と _one/_other も）
vi.mock('../../web/i18n.mjs', async (importOriginal) => {
  const original = await importOriginal<Record<string, unknown>>();
  const dictionary = (await import('../../web/locales/ja/ui.json')).default as Record<string, unknown>;
  const lookup = (key: string) => key.split('.').reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], dictionary);
  return {
    ...original,
    t: (key: string, options: Record<string, unknown> = {}) => {
      const plural = typeof options.count === 'number' ? lookup(`${key}_${options.count === 1 ? 'one' : 'other'}`) ?? lookup(`${key}_other`) : undefined;
      const text = plural ?? lookup(key);
      if (typeof text !== 'string') return key;
      return text.replace(/\{\{(\w+)\}\}/g, (_m, name) => String(options[name] ?? ''));
    },
  };
});

beforeAll(() => {
  if (!HTMLDialogElement.prototype.showModal) {
    HTMLDialogElement.prototype.showModal = function showModal() { this.setAttribute('open', ''); };
    HTMLDialogElement.prototype.close = function close() { this.removeAttribute('open'); };
  }
});

beforeEach(() => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
  });
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

const title = () => t('interrupt.confirm.title');
const dialog = () => screen.queryByRole('dialog', { name: title() });
const confirmButton = () => screen.getByRole('button', { name: t('interrupt.confirm.yes') });
const keepGoing = () => screen.getByRole('button', { name: t('dialog.close') });

test('the confirmation copy exists in both languages', () => {
  for (const key of ['title', 'body', 'yes']) {
    expect(typeof (ja.interrupt.confirm as Record<string, unknown>)[key]).toBe('string');
    expect(typeof (en.interrupt.confirm as Record<string, unknown>)[key]).toBe('string');
  }
  expect(ja.interrupt.confirm.title).toBe('中断しますか？');
  expect(ja.interrupt.confirm.yes).toBe('中断する');
  expect(Object.keys(en.interrupt.confirm)).toEqual(expect.arrayContaining(['children_one', 'children_other']));
  expect(t('interrupt.confirm.children', { count: 2 })).toBe('動いている子 2 件も止まります。');
});

test('only live delegated children are counted: not native sub-agents, commands or ended children', () => {
  expect(liveDelegatedCount([
    { source: 'task', live: true }, { source: 'task', live: true }, { source: 'task', live: false },
    { source: 'native', live: true }, { group: 'command', live: true },
  ])).toBe(2);
  expect(liveDelegatedCount([])).toBe(0);
});

// ---------------------------------------------------------------- 共通の部品

test('asking shows the dialog, puts focus on 中断する so Enter stops, and does not confirm yet', () => {
  const confirm = vi.fn();
  const abort = createAbortConfirmation(createRoot);
  const opener = document.createElement('button');
  document.body.append(opener);
  opener.focus();
  abort.ask({ opener, confirm });
  expect(dialog()).toBeTruthy();
  expect(abort.open).toBe(true);
  expect(confirm).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(confirmButton());
  expect(confirmButton().className).toContain('danger');
  expect(screen.getByText(t('interrupt.confirm.body'))).toBeTruthy();
  abort.dispose();
});

test('中断する confirms once and closes; focus goes back to the button that was pressed', () => {
  const confirm = vi.fn();
  const abort = createAbortConfirmation(createRoot);
  const opener = document.createElement('button');
  document.body.append(opener);
  opener.focus();
  abort.ask({ opener, confirm });
  fireEvent.click(confirmButton());
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(dialog()).toBeNull();
  expect(abort.open).toBe(false);
  expect(document.activeElement).toBe(opener);
  abort.dispose();
});

test('continuing (✖, Escape) closes without confirming', () => {
  const confirm = vi.fn();
  const abort = createAbortConfirmation(createRoot);
  abort.ask({ opener: null, confirm });
  fireEvent.click(keepGoing());
  expect(dialog()).toBeNull();
  abort.ask({ opener: null, confirm });
  expect(dialog()).toBeTruthy();
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  expect(dialog()).toBeNull();
  expect(confirm).not.toHaveBeenCalled();
  abort.dispose();
});

test('close() takes the dialog away without confirming, and asking twice shows one dialog', () => {
  const confirm = vi.fn();
  const abort = createAbortConfirmation(createRoot);
  abort.ask({ opener: null, confirm });
  abort.ask({ opener: null, confirm });
  expect(screen.queryAllByRole('dialog')).toHaveLength(1);
  abort.close();
  expect(dialog()).toBeNull();
  expect(abort.open).toBe(false);
  expect(confirm).not.toHaveBeenCalled();
  abort.close();
  abort.dispose();
});

test('the body mentions the running children only when there are some', () => {
  const abort = createAbortConfirmation(createRoot);
  abort.ask({ opener: null, children: 0, confirm: () => {} });
  expect(dialog()?.textContent).not.toContain(t('interrupt.confirm.children', { count: 0 }));
  expect(dialog()?.textContent).not.toMatch(/\d/);
  abort.close();
  abort.ask({ opener: null, children: 3, confirm: () => {} });
  expect(dialog()?.textContent).toContain(t('interrupt.confirm.children', { count: 3 }));
  abort.dispose();
});

test('while open, a change in the running children redraws the body from the latest count (0 → N shows the line, N → 0 drops it)', () => {
  let count = 0;
  const listeners = new Set<() => void>();
  const notify = () => [...listeners].forEach((listener) => listener());
  const abort = createAbortConfirmation(createRoot);
  abort.ask({ opener: null, children: () => count, watch: (changed) => { listeners.add(changed); return () => { listeners.delete(changed); }; }, confirm: () => {} });
  const opened = dialog();
  expect(opened?.textContent).not.toMatch(/\d/);
  count = 2;
  notify();
  expect(dialog()?.textContent).toContain(t('interrupt.confirm.children', { count: 2 }));
  count = 1;
  notify();
  expect(dialog()?.textContent).toContain(t('interrupt.confirm.children', { count: 1 }));
  count = 0;
  notify();
  expect(dialog()?.textContent).not.toMatch(/\d/);
  expect(dialog()?.textContent).toContain(t('interrupt.confirm.body'));
  // 閉じて開き直さない: 同じ <dialog> のまま、フォーカスも 中断する に残る
  expect(dialog()).toBe(opened);
  expect(document.activeElement).toBe(confirmButton());
  abort.dispose();
});

test('the children watch is released when the dialog closes (continue, confirm, close(), dispose) and a late signal does nothing', () => {
  for (const how of ['keep', 'confirm', 'close', 'dispose'] as const) {
    const listeners = new Set<() => void>();
    const watch = vi.fn((changed: () => void) => { listeners.add(changed); return () => { listeners.delete(changed); }; });
    const abort = createAbortConfirmation(createRoot);
    const late = () => [...listeners].forEach((listener) => listener());
    abort.ask({ opener: null, children: () => 1, watch, confirm: () => {} });
    expect(watch).toHaveBeenCalledTimes(1);
    expect(listeners.size).toBe(1);
    const changed = [...listeners][0];
    if (how === 'keep') fireEvent.click(keepGoing());
    else if (how === 'confirm') fireEvent.click(confirmButton());
    else if (how === 'close') abort.close();
    else abort.dispose();
    expect(listeners.size, how).toBe(0);
    changed();
    late();
    expect(dialog(), how).toBeNull();
    abort.dispose();
  }
});

test('a children signal that arrives after the dialog was replaced by a new ask does not touch the new one', () => {
  const first = new Set<() => void>();
  const abort = createAbortConfirmation(createRoot);
  abort.ask({ opener: null, children: () => 5, watch: (changed) => { first.add(changed); return () => { first.delete(changed); }; }, confirm: () => {} });
  const staleSignal = [...first][0];
  abort.close();
  abort.ask({ opener: null, children: () => 0, confirm: () => {} });
  staleSignal();
  expect(dialog()?.textContent).not.toMatch(/\d/);
  abort.dispose();
});

// ---------------------------------------------------------------- チャットの入力欄（web/interrupt.mjs）

function mountChat({ running = true, items = [] as Loose[], turnStartedAt = null as string | null, remoteMark = null as string | null, result = undefined as Loose | undefined, error = null as Error | null, readRunning = null as ((sessionId: string) => Promise<Loose>) | null, liveActivity = false as boolean } = {}) {
  const els: Record<string, HTMLElement & Loose> = {};
  for (const id of ['abort', 'resume', 'resumeLabel', 'resumeNote', 'prompt', 'settingsError']) {
    els[id] = document.createElement(id === 'prompt' ? 'textarea' : 'button') as HTMLElement & Loose;
    document.body.append(els[id]);
  }
  const state: Loose = {
    current: 's1', sessions: [{ id: 's1' }, { id: 's2' }], runningIds: new Set(running ? ['s1'] : []), waitingCards: new Map(),
    stopping: new Set(), submitting: false, attached: [],
    // サーバーの running のターン行（startedAt はターンごとに違う）
    work: { turns: turnStartedAt ? [{ sessionId: 's1', startedAt: turnStartedAt }] : [] },
    // 手元以外のホストの会話の印（そのホストの running から。web/client-wire/hosts.mjs）。手元の稼働（work.turns）には載らない
    remoteTurnMarks: new Map(remoteMark ? [['s1', { hostId: 'pcbzzzzzzzzzzzzzzzzc7vwhhi', startedAt: remoteMark }]] : []),
  };
  const aborted: (string | null)[] = [];
  const marks: (string | null | undefined)[] = [];
  const request = vi.fn(async (id: string | null, turn?: string | null) => { aborted.push(id); marks.push(turn); if (error) throw error; return result; });
  // 背景の動き（子の増減）の合図。開いている確かめが本文を描き直すために購読する
  const listeners = new Set<() => void>();
  const watchBackground = vi.fn((changed: () => void) => { listeners.add(changed); return () => { listeners.delete(changed); }; });
  // liveActivity のときは実物の稼働表示（web/live-turn.mjs）を筋へ描かせる。模造では「中断している」の文字が残るか見えない
  let thread: HTMLElement | null = null;
  let activity: Loose = { show: vi.fn(), hide: vi.fn(), text: '' };
  if (liveActivity) {
    thread = document.createElement('div');
    const log = document.createElement('div');
    log.append(thread);
    document.body.append(log);
    activity = createLiveTurn({
      thread, log,
      isRunning: () => state.runningIds.has(state.current),
      stopping: () => state.stopping.has(state.current),
      behind: () => null, backgroundCounts: () => ({ live: 0 }),
      turnStart: () => null,
      aiMsg: () => document.createElement('div'),
      placeRow: (node: HTMLElement) => { const wrap = document.createElement('div'); wrap.className = 'mw'; wrap.append(node); thread!.append(wrap); },
      atBottom: () => true, followBottom: () => {}, relayout: () => {}, onActivity: () => {},
      replaying: () => false, painting: () => false, nextSeq: () => 1,
    }).activity;
  }
  const interrupt = createClientInterrupt({
    $: (id: string) => els[id], state, belongsHere: () => true,
    activity, syncRunState: vi.fn(), syncWorkStop: vi.fn(), syncSendMore: vi.fn(),
    retiredHere: () => null, freshSessionId: null, submittingMessages: new Set(), uploadsHere: () => [], outboxes: new Map(),
    controls: { fit: vi.fn() }, promptPlaceholder: () => '', conversationRequests: { abort: request },
    conversationSupport: { resume: vi.fn() }, completionNotifications: { requestPermission: vi.fn() },
    backgroundItems: () => items, watchBackground, readRunning,
    createAbortConfirmation: () => createAbortConfirmation(createRoot),
  });
  interrupt.bindResume();
  interrupt.bindStop();
  interrupt.syncStopAndResume();
  const notify = () => [...listeners].forEach((listener) => listener());
  const note = () => els.settingsError;
  return { interrupt, state, abort: els.abort, request, aborted, marks, items, listeners, notify, watchBackground, note, activity, thread };
}

test('chat: pressing 中断 shows the dialog and does not stop yet', () => {
  const m = mountChat();
  expect(m.abort.hidden).toBe(false);
  fireEvent.click(m.abort);
  expect(dialog()).toBeTruthy();
  expect(m.request).not.toHaveBeenCalled();
  expect(m.state.stopping.has('s1')).toBe(false);
});

test('chat: 続ける (✖) does not stop', () => {
  const m = mountChat();
  fireEvent.click(m.abort);
  fireEvent.click(keepGoing());
  expect(dialog()).toBeNull();
  expect(m.request).not.toHaveBeenCalled();
  expect(m.state.stopping.has('s1')).toBe(false);
});

test('chat: 中断する stops the session that was showing, once', () => {
  const m = mountChat();
  fireEvent.click(m.abort);
  fireEvent.click(confirmButton());
  expect(dialog()).toBeNull();
  expect(m.aborted).toEqual(['s1']);
  expect(m.state.stopping.has('s1')).toBe(true);
});

test('chat: the dialog closes without stopping when the response ends while it is open', () => {
  const m = mountChat();
  fireEvent.click(m.abort);
  expect(dialog()).toBeTruthy();
  m.state.runningIds.delete('s1');
  m.interrupt.syncStopAndResume();
  expect(m.abort.hidden).toBe(true);
  expect(dialog()).toBeNull();
  expect(m.request).not.toHaveBeenCalled();
});

test('chat: the dialog closes when another conversation is shown', () => {
  const m = mountChat();
  fireEvent.click(m.abort);
  m.state.current = 's2';
  m.state.runningIds.add('s2');
  m.interrupt.syncStopAndResume();
  expect(dialog()).toBeNull();
  expect(m.request).not.toHaveBeenCalled();
});

test('chat: the body counts the live delegated children of this conversation', () => {
  const m = mountChat({ items: [
    { source: 'task', live: true }, { source: 'task', live: true }, { source: 'task', live: false }, { source: 'native', live: true },
  ] });
  fireEvent.click(m.abort);
  expect(dialog()?.textContent).toContain(t('interrupt.confirm.children', { count: 2 }));
});

test('chat: without children the body has no children line', () => {
  const m = mountChat();
  fireEvent.click(m.abort);
  expect(dialog()?.textContent).toContain(t('interrupt.confirm.body'));
  expect(dialog()?.textContent).not.toMatch(/\d/);
});

// ---- 確かめている間に応答が替わった（Devin の指摘 1）

test('chat: 中断する sends the mark of the response that was running when the dialog opened', () => {
  const m = mountChat({ turnStartedAt: '2026-01-01T00:00:00.000Z' });
  fireEvent.click(m.abort);
  fireEvent.click(confirmButton());
  expect(m.aborted).toEqual(['s1']);
  expect(m.marks).toEqual(['2026-01-01T00:00:00.000Z']);
});

test('chat: the dialog closes without stopping when the response was replaced by the next one while it was open', () => {
  const m = mountChat({ turnStartedAt: 'T1' });
  fireEvent.click(m.abort);
  expect(dialog()).toBeTruthy();
  // 応答が終わって次の応答が始まった（running のままなので、止められる状態は続く。印だけが替わる）
  m.state.work = { turns: [{ sessionId: 's1', startedAt: 'T2' }] };
  m.interrupt.syncStopAndResume();
  expect(m.abort.hidden).toBe(false);
  expect(dialog()).toBeNull();
  expect(m.request).not.toHaveBeenCalled();
});

test('chat: 中断する pressed before the screen noticed the replacement does not ask the server to stop (and does not show 中断している)', () => {
  const m = mountChat({ turnStartedAt: 'T1' });
  fireEvent.click(m.abort);
  m.state.work = { turns: [{ sessionId: 's1', startedAt: 'T2' }] };
  fireEvent.click(confirmButton());
  expect(m.request).not.toHaveBeenCalled();
  expect(m.state.stopping.has('s1')).toBe(false);
});

test('chat: when the server did not stop anything (stale), the stopping look is taken back', async () => {
  const m = mountChat({ turnStartedAt: 'T1', result: { aborted: 0, reason: 'user', stale: true } });
  fireEvent.click(m.abort);
  fireEvent.click(confirmButton());
  expect(m.state.stopping.has('s1')).toBe(true);
  await vi.waitFor(() => expect(m.state.stopping.has('s1')).toBe(false));
});

test('chat: when the stop request itself fails, running is reread and the failure is shown (not silent)', async () => {
  const readRunning = vi.fn(async () => ({ turns: [{ sessionId: 's1', startedAt: 'T1' }] }));
  const m = mountChat({ turnStartedAt: 'T1', error: new Error('offline'), readRunning });
  fireEvent.click(m.abort);
  fireEvent.click(confirmButton());
  await vi.waitFor(() => expect(m.note().textContent).toBe(t('interrupt.confirm.failed')));
  expect(readRunning).toHaveBeenCalledWith('s1');
  expect(m.state.stopping.has('s1')).toBe(false);
  expect(m.activity.show).toHaveBeenLastCalledWith(ACTIVITY_LABEL.running);
});

test('chat: when running cannot be reread after a failed stop request, it does not assume the response is running', async () => {
  const readRunning = vi.fn(async () => { throw new Error('unreachable'); });
  const m = mountChat({ turnStartedAt: 'T1', error: new Error('offline'), readRunning });
  fireEvent.click(m.abort);
  fireEvent.click(confirmButton());
  await vi.waitFor(() => expect(m.note().textContent).toBe(t('interrupt.confirm.failed')));
  expect(m.state.stopping.has('s1')).toBe(false);
  expect(m.activity.show).not.toHaveBeenLastCalledWith(ACTIVITY_LABEL.running);
});

test('chat: when running cannot be reread, the 「中断している」 line does not stay at the end of the thread', async () => {
  const readRunning = vi.fn(async () => { throw new Error('unreachable'); });
  const m = mountChat({ turnStartedAt: 'T1', error: new Error('offline'), readRunning, liveActivity: true });
  fireEvent.click(m.abort);
  fireEvent.click(confirmButton());
  expect(m.thread!.querySelector('.m.activity .txt')?.textContent).toBe(ACTIVITY_LABEL.stopping);
  await vi.waitFor(() => expect(m.note().textContent).toBe(t('interrupt.confirm.failed')));
  await vi.waitFor(() => expect(m.thread!.querySelector('.m.activity')).toBeNull());
  expect(m.state.stopping.has('s1')).toBe(false);
  expect(m.thread!.textContent).not.toContain(ACTIVITY_LABEL.stopping);
});

test.each([
  { shape: 'empty', result: null as Loose | null },
  { shape: 'no aborted number', result: { reason: 'user' } as Loose | null },
])('chat: a malformed stop reply ($shape) is treated like a failure, not a success', async ({ result }) => {
  const readRunning = vi.fn(async () => ({ turns: [{ sessionId: 's1', startedAt: 'T1' }] }));
  const m = mountChat({ turnStartedAt: 'T1', result, readRunning });
  fireEvent.click(m.abort);
  fireEvent.click(confirmButton());
  await vi.waitFor(() => expect(m.note().textContent).toBe(t('interrupt.confirm.failed')));
  expect(readRunning).toHaveBeenCalledWith('s1');
  expect(m.state.stopping.has('s1')).toBe(false);
  m.interrupt.syncStopAndResume();
  expect(m.abort.disabled).toBe(false);
});

test('chat: when the stop request fails but the reread shows it is stopping, the stopping look stays', async () => {
  const readRunning = vi.fn(async () => ({ turns: [{ sessionId: 's1', startedAt: 'T1', stopping: true }] }));
  const m = mountChat({ turnStartedAt: 'T1', error: new Error('offline'), readRunning });
  fireEvent.click(m.abort);
  fireEvent.click(confirmButton());
  await vi.waitFor(() => expect(readRunning).toHaveBeenCalledWith('s1'));
  await Promise.resolve();
  expect(m.state.stopping.has('s1')).toBe(true);
  expect(m.note().textContent).not.toBe(t('interrupt.confirm.failed'));
});

test('chat: when the server stopped nothing without stale, running is reread and the end is shown (not left stopping)', async () => {
  let m: ReturnType<typeof mountChat>;
  const readRunning = vi.fn(async () => { m.state.runningIds.delete('s1'); return { turns: [] }; });
  m = mountChat({ turnStartedAt: 'T1', result: { aborted: 0, reason: 'user', tasks: 0, pausedMessages: 0 }, readRunning });
  fireEvent.click(m.abort);
  fireEvent.click(confirmButton());
  await vi.waitFor(() => expect(m.note().textContent).toBe(t('interrupt.confirm.ended')));
  expect(readRunning).toHaveBeenCalledWith('s1');
  expect(m.state.stopping.has('s1')).toBe(false);
});

test('chat: when only delegated children or held messages were stopped, it is not reported as nothing stopped', async () => {
  const readRunning = vi.fn(async () => ({ turns: [] }));
  const m = mountChat({ turnStartedAt: 'T1', result: { aborted: 0, reason: 'user', tasks: 1, pausedMessages: 0 }, readRunning });
  fireEvent.click(m.abort);
  fireEvent.click(confirmButton());
  await vi.waitFor(() => expect(readRunning).toHaveBeenCalledWith('s1'));
  await vi.waitFor(() => expect(m.state.stopping.has('s1')).toBe(false));
  expect(m.note().textContent).toBe('');
});

// ---- 2 回目の確かめの指摘（ほかのホストのチャット・入れ替わりの知らせ）

test('chat on another host: 中断する sends the mark taken from that host\'s running, although state.work.turns has none', () => {
  const m = mountChat({ remoteMark: '2026-01-01T00:00:00.000Z' });
  fireEvent.click(m.abort);
  fireEvent.click(confirmButton());
  expect(m.aborted).toEqual(['s1']);
  expect(m.marks).toEqual(['2026-01-01T00:00:00.000Z']);
});

test('chat on another host: the dialog closes without stopping when that host\'s next response replaced the one it was opened on', () => {
  const m = mountChat({ remoteMark: 'R1' });
  fireEvent.click(m.abort);
  expect(dialog()).toBeTruthy();
  m.state.remoteTurnMarks.set('s1', { hostId: 'pcbzzzzzzzzzzzzzzzzc7vwhhi', startedAt: 'R2' });
  m.interrupt.syncStopAndResume();
  expect(m.abort.hidden).toBe(false);
  expect(dialog()).toBeNull();
  expect(m.request).not.toHaveBeenCalled();
});

test('chat on another host: with no mark known it stops as before (no mark sent)', () => {
  const m = mountChat();
  fireEvent.click(m.abort);
  fireEvent.click(confirmButton());
  expect(m.aborted).toEqual(['s1']);
  expect(m.marks).toEqual([null]);
});

test('chat: when the server says stale while another response runs, a notice says so (not silent)', async () => {
  const m = mountChat({ turnStartedAt: 'T1', result: { aborted: 0, reason: 'user', stale: true } });
  fireEvent.click(m.abort);
  fireEvent.click(confirmButton());
  await vi.waitFor(() => expect(m.state.stopping.has('s1')).toBe(false));
  expect(m.note().textContent).toBe(t('interrupt.confirm.stale'));
});

test('chat: when the server says stale and nothing runs any more, the notice says it had already finished', async () => {
  const m = mountChat({ turnStartedAt: 'T1', result: { aborted: 0, reason: 'user', stale: true } });
  fireEvent.click(m.abort);
  fireEvent.click(confirmButton());
  m.state.runningIds.delete('s1');
  await vi.waitFor(() => expect(m.note().textContent).toBe(t('interrupt.confirm.ended')));
});

test('chat: 中断する pressed after the screen already knew about the replacement shows the notice instead of doing nothing', () => {
  const m = mountChat({ turnStartedAt: 'T1' });
  fireEvent.click(m.abort);
  m.state.work = { turns: [{ sessionId: 's1', startedAt: 'T2' }] };
  fireEvent.click(confirmButton());
  expect(m.request).not.toHaveBeenCalled();
  expect(m.note().textContent).toBe(t('interrupt.confirm.stale'));
});

test('chat on another host: after a stale answer the old mark is dropped, so pressing again stops the current response', async () => {
  const m = mountChat({ remoteMark: 'R1', result: { aborted: 0, reason: 'user', stale: true } });
  fireEvent.click(m.abort);
  fireEvent.click(confirmButton());
  await vi.waitFor(() => expect(m.note().textContent).toBe(t('interrupt.confirm.stale')));
  expect(m.state.remoteTurnMarks.has('s1')).toBe(false);
  fireEvent.click(m.abort);
  fireEvent.click(confirmButton());
  expect(m.marks).toEqual(['R1', null]);
});

test('chat: after a stale answer the 「中断している」 line goes back to the running look (nothing is being stopped)', async () => {
  const m = mountChat({ turnStartedAt: 'T1', result: { aborted: 0, reason: 'user', stale: true } });
  fireEvent.click(m.abort);
  fireEvent.click(confirmButton());
  expect(m.activity.show).toHaveBeenLastCalledWith(ACTIVITY_LABEL.stopping);
  await vi.waitFor(() => expect(m.state.stopping.has('s1')).toBe(false));
  expect(m.activity.show).toHaveBeenLastCalledWith(ACTIVITY_LABEL.running);
});

test('chat: when the server stopped it, the stopping look stays until the server says it ended', async () => {
  const m = mountChat({ turnStartedAt: 'T1', result: { aborted: 1, reason: 'user' } });
  fireEvent.click(m.abort);
  fireEvent.click(confirmButton());
  await Promise.resolve();
  await Promise.resolve();
  expect(m.state.stopping.has('s1')).toBe(true);
  expect(m.activity.show).toHaveBeenLastCalledWith(ACTIVITY_LABEL.stopping);
});

test('chat: without a mark (waiting only for an approval) it stops as before and sends no mark', () => {
  const m = mountChat({ running: false });
  m.state.waitingCards.set('p1', { blocking: true, sessionId: 's1' });
  m.interrupt.syncStopAndResume();
  expect(m.abort.hidden).toBe(false);
  fireEvent.click(m.abort);
  fireEvent.click(confirmButton());
  expect(m.aborted).toEqual(['s1']);
  expect(m.marks).toEqual([null]);
});

// ---- 開いている間に子の数が変わった（Devin の指摘 2）

test('chat: while the dialog is open, children that appear or end change the body (no close and reopen)', () => {
  const m = mountChat();
  fireEvent.click(m.abort);
  const opened = dialog();
  expect(m.watchBackground).toHaveBeenCalledTimes(1);
  expect(opened?.textContent).not.toMatch(/\d/);
  m.items.push({ source: 'task', live: true }, { source: 'task', live: true });
  m.notify();
  expect(dialog()?.textContent).toContain(t('interrupt.confirm.children', { count: 2 }));
  m.items[0].live = false;
  m.items[1].live = false;
  m.notify();
  expect(dialog()?.textContent).not.toMatch(/\d/);
  expect(dialog()).toBe(opened);
  expect(document.activeElement).toBe(confirmButton());
});

test('chat: the background watch is released when the dialog closes', () => {
  const m = mountChat();
  fireEvent.click(m.abort);
  expect(m.listeners.size).toBe(1);
  fireEvent.click(keepGoing());
  expect(m.listeners.size).toBe(0);
  fireEvent.click(m.abort);
  expect(m.listeners.size).toBe(1);
  fireEvent.click(confirmButton());
  expect(m.listeners.size).toBe(0);
});
