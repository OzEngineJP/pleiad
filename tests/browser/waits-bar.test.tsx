// @vitest-environment jsdom
// 入力欄の上の「あなた待ち」（web/ui/composer/WaitsBar.tsx）: 札の数と一覧は、今開いている会話・スレッドの待ちだけ。
// ほかの場所の待ちは出さない（見出し「ほかの場所」も無い）。この場所に待ちが無ければ札ごと出さない。場所が替わったら選び直す。
// 元の一覧（uiStore.openWaits）と数え方は変えない（ほかの場所の待ちは通知の画面の「あなた待ち」で見る）。
import { cleanup, fireEvent } from '@testing-library/react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { mountWaitsBar } from '../../web/ui/composer/WaitsBar';
import { configureWaitsHub, placesChanged } from '../../web/ui/composer/waits-hub.mjs';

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
    subscribe: (fn: () => void) => { subs.add(fn); return () => { subs.delete(fn); }; },
    set(next: Loose) { state = { ...state, ...next }; for (const fn of [...subs]) fn(); },
  };
}

function mount(store: ReturnType<typeof fakeStore>, place: () => string | null) {
  configureWaitsHub({ store, invoke: async () => ({}), open: () => true, drop: () => {}, titleOf: () => '' });
  const strip = document.createElement('div');
  strip.className = 'context-strip';
  const form = document.createElement('form');
  const input = document.createElement('textarea');
  form.append(input);
  document.body.append(strip, form);
  const bar = mountWaitsBar(createRoot, { strip, form, input, place, idPrefix: 't', visible: () => true });
  return { strip, bar };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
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
