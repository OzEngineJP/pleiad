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

// ---------------------------------------------------------------- チャットの入力欄（web/interrupt.mjs）

function mountChat({ running = true, items = [] as Loose[] } = {}) {
  const els: Record<string, HTMLElement & Loose> = {};
  for (const id of ['abort', 'resume', 'resumeLabel', 'resumeNote', 'prompt', 'settingsError']) {
    els[id] = document.createElement(id === 'prompt' ? 'textarea' : 'button') as HTMLElement & Loose;
    document.body.append(els[id]);
  }
  const state: Loose = {
    current: 's1', sessions: [{ id: 's1' }, { id: 's2' }], runningIds: new Set(running ? ['s1'] : []), waitingCards: new Map(),
    stopping: new Set(), submitting: false, attached: [],
  };
  const aborted: (string | null)[] = [];
  const request = vi.fn(async (id: string | null) => { aborted.push(id); });
  const interrupt = createClientInterrupt({
    $: (id: string) => els[id], state, belongsHere: () => true,
    activity: { show: vi.fn() }, syncRunState: vi.fn(), syncWorkStop: vi.fn(), syncSendMore: vi.fn(),
    retiredHere: () => null, freshSessionId: null, submittingMessages: new Set(), uploadsHere: () => [], outboxes: new Map(),
    controls: { fit: vi.fn() }, promptPlaceholder: () => '', conversationRequests: { abort: request },
    conversationSupport: { resume: vi.fn() }, completionNotifications: { requestPermission: vi.fn() },
    backgroundItems: () => items,
    createAbortConfirmation: () => createAbortConfirmation(createRoot),
  });
  interrupt.bindResume();
  interrupt.bindStop();
  interrupt.syncStopAndResume();
  return { interrupt, state, abort: els.abort, request, aborted };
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
