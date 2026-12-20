// @vitest-environment jsdom
// 入力欄の上の「あなた待ち」（web/ui/composer/WaitsBar.tsx）: 札の数と一覧は、今開いている会話・スレッドの待ちだけ。
// ほかの場所の待ちは出さない（見出し「ほかの場所」も無い）。この場所に待ちが無ければ札ごと出さない。場所が替わったら選び直す。
// 元の一覧（uiStore.openWaits）と数え方は変えない（ほかの場所の待ちは通知の画面の「あなた待ち」で見る）。
import { cleanup, fireEvent } from '@testing-library/react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { mountWaitsBar } from '../../web/ui/composer/WaitsBar';
import { configureWaitsHub, placesChanged, UNDO_MS } from '../../web/ui/composer/waits-hub.mjs';
import { createOpenWaits } from '../../web/ui/data/open-waits.mjs';
import { configureMessageRefs } from '../../web/message-refs.mjs';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;

type Loose = Record<string, any>;

const row = (id: string, place: string, at: number, title: string): Loose => ({
  id, at, kind: 'wait', title, target: { sessionId: place.split('/')[1] },
  wait: { ask: 'approval', place: { kind: 'chat', id: place }, source: { card: `card-${id}` } },
});

function fakeStore(initial: Loose) {
  let state = initial;
  const subs = new Set<() => void>();
  return {
    getState: () => state,
    setState(fn: (s: Loose) => object) { this.set(fn(state)); },
    subscribe: (fn: () => void) => { subs.add(fn); return () => { subs.delete(fn); }; },
    set(next: Loose) { state = { ...state, ...next }; for (const fn of [...subs]) fn(); },
  };
}

function mount(store: ReturnType<typeof fakeStore>, place: () => string | null, invoke = async () => ({})) {
  configureWaitsHub({ store, invoke, open: () => true, drop: () => {}, titleOf: () => '' });
  const strip = document.createElement('div');
  strip.className = 'context-strip';
  const form = document.createElement('form');
  const input = document.createElement('textarea');
  form.append(input);
  document.body.append(strip, form);
  const bar = mountWaitsBar(createRoot, { strip, form, input, place, idPrefix: 't', visible: () => true });
  return { strip, bar, waits: createOpenWaits({ store, invoke }) };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const question = (id: string) => {
  const q = row(id, 's/here', 1, '質問');
  q.wait.ask = 'text';
  q.ask = 'todo';
  q.wait.source = { todo: { id, scope: { kind: 'session', id: 'here' } } };
  q.todoTitle = '質問';
  return q;
};
function details(strip: HTMLElement, id: string) {
  flushSync(() => { fireEvent.click(chip(strip)!); });
  flushSync(() => { fireEvent.click(document.querySelector(`[data-id="${id}"] .wact`)!); });
}
const list = (text: string, scopeId = 'here') => ({
  scopeKind: 'session', scopeId, items: [{ id: 'a', title: '質問', text }],
});

test('発言のない待ちは詳細を開いた時だけ会話の ToDo の説明を読む', async () => {
  const invoke = vi.fn(async () => list('本文'));
  const store = fakeStore({ current: 'here', openWaits: { items: [question('a')], loaded: true } });
  const { strip, bar, waits } = mount(store, () => 's/here', invoke);
  try {
    await settle();
    expect(invoke).not.toHaveBeenCalled();
    details(strip, 'a');
    await vi.waitFor(() => expect(document.querySelector('.wd-b')?.textContent).toBe('本文'));
    expect(invoke).toHaveBeenCalledWith('todos.list', { sessionId: 'here', includeDone: false });
    invoke.mockResolvedValueOnce(list('編集後'));
    waits.onTodoChanged({ type: 'todosChanged', scopeKind: 'session', scopeId: 'here', rev: 2 }, null);
    await vi.waitFor(() => expect(document.querySelector('.wd-b')?.textContent).toBe('編集後'));
  } finally { bar.destroy(); }
});

test('質問リンクのないスレッドでは、同じスレッドの別の会話を起点に未完了の ToDo の説明を表示する', async () => {
  const q = question('a');
  q.wait.place = { kind: 'thread', id: 'c/channel/thread' };
  q.wait.source.todo.scope = { kind: 'thread', id: 'bot:thread' };
  q.target = { sessionId: 'other-session', channelId: 'channel', threadId: 'thread' };
  const invoke = vi.fn(async () => ({
    scopeKind: 'thread', scopeId: 'bot:thread', sessionId: 'other-session',
    items: [{ id: 'a', title: '質問', text: 'スレッドの説明', status: 'doing', humanWaiting: true }],
  }));
  const store = fakeStore({ current: 'current-session', openWaits: { items: [q], loaded: true } });
  const { strip, bar } = mount(store, () => 'c/channel/thread', invoke);
  try {
    await settle();
    details(strip, 'a');
    await vi.waitFor(() => expect(document.querySelector('.wd-b')?.textContent).toBe('スレッドの説明'));
    expect(invoke).toHaveBeenCalledWith('todos.list', { sessionId: 'other-session', includeDone: false });
  } finally { bar.destroy(); }
});

test('別の会話の結果、題だけの項目、切り替える前の遅い応答を表示しない', async () => {
  let finish!: (out: ReturnType<typeof list>) => void;
  const slow = new Promise<ReturnType<typeof list>>(resolve => { finish = resolve; });
  const invoke = vi.fn().mockReturnValueOnce(slow).mockResolvedValueOnce(list('他の会話', 'other'))
    .mockResolvedValueOnce({ ...list(''), items: [{ id: 'a', title: null, text: '質問' }] });
  const store = fakeStore({ current: 'here', openWaits: { items: [question('a'), question('b')], loaded: true } });
  const { strip, bar, waits } = mount(store, () => 's/here', invoke);
  try {
    await settle();
    details(strip, 'b');
    await settle();
    details(strip, 'a');
    finish({ ...list(''), items: [{ id: 'b', title: '質問', text: '前の説明' }] });
    await settle();
    expect(document.querySelector('.wd-b')?.textContent).toBe('');
    waits.onTodoChanged({ type: 'todosChanged', scopeKind: 'session', scopeId: 'here', rev: 3 }, null);
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(3));
    await settle();
    expect(document.querySelector('.wd-b')?.textContent).toBe('');
  } finally { bar.destroy(); }
});

test('別のホストの bot の待ちはそのホストだけで読み、追加元の会話が違う本文は出さない', async () => {
  const q = question('a');
  q.hostId = 'remote';
  q.wait.source.todo.scope = { kind: 'bot', id: 'bot1' };
  const invoke = vi.fn();
  const invokeOn = vi.fn(async () => ({
    scopeKind: 'bot', scopeId: 'bot1', items: [{ id: 'a', title: '質問', text: '別の説明', origin: { sessionId: 'other' } }],
  }));
  const store = fakeStore({ current: 'here', openWaits: { items: [q], loaded: true } });
  const { strip, bar } = mount(store, () => 's/here', invoke);
  configureWaitsHub({ invokeOn, hostId: () => 'remote' });
  try {
    await settle();
    details(strip, 'a');
    await settle();
    expect(invokeOn).toHaveBeenCalledWith('remote', 'todos.list', { botId: 'bot1', includeDone: false });
    expect(invoke).not.toHaveBeenCalled();
    expect(document.querySelector('.wd-b')?.textContent).toBe('');
  } finally { bar.destroy(); configureWaitsHub({ invokeOn: null, hostId: () => '' }); }
});

test.each([true, false])('元の発言を読める場合だけ発言を優先する（取得成功 %s）', async found => {
  const q = question('a');
  q.wait.askedIn = 's/here/msg';
  let finish!: (out: Loose) => void;
  const message = new Promise<Loose>(resolve => { finish = resolve; });
  const read = vi.fn(async (op: string) => op === 'sessions.messageBody' ? message : { title: '会話' });
  configureMessageRefs({ invoke: read });
  const invoke = vi.fn(async () => list('説明'));
  const store = fakeStore({ current: 'here', openWaits: { items: [q], loaded: true } });
  const { strip, bar } = mount(store, () => 's/here', invoke);
  try {
    await settle();
    details(strip, 'a');
    await settle();
    expect(read).toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
    finish(found ? { uuid: 'msg', text: '元の発言', role: 'assistant' } : {});
    await vi.waitFor(() => expect(document.querySelector('.wd-b')?.textContent).toContain(found ? '元の発言' : '説明'));
    expect(invoke).toHaveBeenCalledTimes(found ? 0 : 1);
  } finally { bar.destroy(); configureMessageRefs({ invoke: null }); }
});
const chip = (strip: HTMLElement) => strip.querySelector<HTMLButtonElement>('.wbar');
/** 札を押して開いた一覧の行（札の数と同じもの）。読んだら閉じる */
function shownRows(strip: HTMLElement) {
  const button = chip(strip)!;
  flushSync(() => { fireEvent.click(button); });
  const ids = [...document.querySelectorAll<HTMLElement>('.waits-list .wrow')].map((el) => el.dataset.id);
  flushSync(() => { fireEvent.click(button); });
  return ids;
}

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

const items = [row('a1', 's/here', 3, 'here-1'), row('a2', 's/here', 2, 'here-2'), row('b1', 's/other', 4, 'other-1')];

test('札の数と一覧は今の会話の待ちだけ。ほかの場所の行と見出しは出さない', async () => {
  const store = fakeStore({ current: 'here', openWaits: { items, waiting: items.length, loaded: true } });
  const { strip, bar } = mount(store, () => 's/here');
  await settle();
  const button = chip(strip);
  expect(button).not.toBeNull();
  expect(strip.dataset.waits).toBe('1');
  expect(button!.getAttribute('aria-controls')).toBe('t-waits');
  flushSync(() => { fireEvent.click(button!); });
  const list = document.querySelector('.waits-list');
  expect(list).not.toBeNull();
  expect([...list!.querySelectorAll('.wrow')].map((el) => (el as HTMLElement).dataset.id)).toEqual(['a1', 'a2']);
  expect(list!.querySelector('.head')).toBeNull();
  expect(list!.textContent).not.toContain('other-1');
  // 元の一覧は 3 件のまま（数え方は変えない）
  expect(store.getState().openWaits.items).toHaveLength(3);
  bar.destroy();
});

test('件数が増えても ◆ は共通の浮く面の class を持たない', async () => {
  const first = row('a1', 's/here', 2, 'here-1');
  const second = row('a2', 's/here', 1, 'here-2');
  const store = fakeStore({ current: 'here', openWaits: { items: [first], loaded: true } });
  const { strip, bar } = mount(store, () => 's/here');
  await settle();
  flushSync(() => store.set({ openWaits: { items: [first, second], loaded: true } }));
  await settle();
  const mark = strip.querySelector<HTMLElement>('.wbar .mk');
  expect(mark).not.toBeNull();
  expect(mark!.classList.contains('mk-pop')).toBe(true);
  expect(mark!.classList.contains('pop')).toBe(false);
  expect(getComputedStyle(mark!).position).not.toBe('absolute');
  expect(getComputedStyle(mark!).position).not.toBe('fixed');
  bar.destroy();
});

test('今の会話に待ちが無ければ、ほかの場所に待ちがあっても札ごと出さない', async () => {
  const store = fakeStore({ current: 'quiet', openWaits: { items, waiting: items.length, loaded: true } });
  const { strip, bar } = mount(store, () => 's/quiet');
  await settle();
  expect(strip.dataset.waits).toBe('');
  bar.destroy();
});

test('開いている会話が替わったら（uiStore.current）、その会話の待ちに選び直す', async () => {
  const store = fakeStore({ current: 'quiet', openWaits: { items, waiting: items.length, loaded: true } });
  const { strip, bar } = mount(store, () => `s/${store.getState().current}`);
  await settle();
  expect(strip.dataset.waits).toBe('');
  flushSync(() => store.set({ current: 'other' }));
  await settle();
  expect(strip.dataset.waits).toBe('1');
  expect(shownRows(strip)).toEqual(['b1']);
  flushSync(() => store.set({ current: 'here' }));
  await settle();
  expect(shownRows(strip)).toEqual(['a1', 'a2']);
  bar.destroy();
});

test('スレッド・投稿の入力欄は placesChanged で選び直す', async () => {
  const store = fakeStore({ current: null, openWaits: { items, waiting: items.length, loaded: true } });
  let place: string | null = null;
  const { strip, bar } = mount(store, () => place);
  await settle();
  expect(strip.dataset.waits).toBe('');
  place = 's/other';
  flushSync(() => placesChanged());
  await settle();
  expect(strip.dataset.waits).toBe('1');
  expect(shownRows(strip)).toEqual(['b1']);
  bar.destroy();
});

test('文字の質問だけを外し、一覧を閉じても取り消せる。期限後の通知で行を再表示しない', async () => {
  const questions = items.slice(0, 2).map(r => ({ ...r, wait: { ...r.wait, ask: 'text' } }));
  const rows = [...questions, row('card', 's/here', 1, 'card')];
  const store = fakeStore({ current: 'here', openWaits: { items: rows, loaded: true } });
  const { strip, bar } = mount(store, () => 's/here');
  const invoke = vi.fn(async () => ({ dismissed: true }));
  configureWaitsHub({ invoke, drop: (id: string) => store.set({ openWaits: { items: rows.filter(r => r.id !== id), loaded: true } }) });
  const click = (selector: string) => flushSync(() => { fireEvent.click(document.querySelector(selector)!); });
  await settle();
  vi.useFakeTimers();
  try {
    click('.wbar');
    expect(document.querySelectorAll('.wdel')).toHaveLength(2);
    click('.wdel');
    click('.wdel');
    click('.wbar');
    click('.file-toast-action');
    click('.wbar');
    expect(document.querySelectorAll('.wdel')).toHaveLength(2);
    click('.wdel');
    await vi.advanceTimersByTimeAsync(UNDO_MS - 1);
    expect(invoke).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(invoke).toHaveBeenCalledExactlyOnceWith('notifications.dismiss', { id: 'a1' });
    expect(strip.dataset.waits).toBe('1');
    expect(document.querySelector('.wrow[data-id="a1"]')).toBeNull();
  } finally {
    vi.useRealTimers();
    bar.destroy();
  }
});

test('スマホは文字の質問だけ行から詳細を開き、承認とフォームは回答するボタンを残す', async () => {
  vi.mocked(window.matchMedia).mockImplementation(query => ({
    matches: query === '(max-width:480px)', addEventListener: vi.fn(), removeEventListener: vi.fn(),
  } as unknown as MediaQueryList));
  const rows = ['text', 'approval', 'form'].map(ask => {
    const r = row(ask, 's/here', 1, ask);
    r.wait.ask = ask;
    return r;
  });
  const store = fakeStore({ current: 'here', openWaits: { items: rows, loaded: true } });
  const { strip, bar } = mount(store, () => 's/here');
  await settle();
  flushSync(() => { fireEvent.click(chip(strip)!); });
  expect(document.querySelectorAll('.wact')).toHaveLength(2);
  expect(document.querySelector('[data-id="text"] .wact')).toBeNull();
  expect(document.querySelectorAll('.wdel')).toHaveLength(1);
  flushSync(() => { fireEvent.click(document.querySelector('[data-id="text"] .wmain')!); });
  expect(document.querySelector('.wd.top .wd-ok')).not.toBeNull();
  bar.destroy();
});
