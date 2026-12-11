// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createUiStore } from '../../web/ui/data/ui-store.mjs';
import { setupFrame } from '../../web/frame-bridge.mjs';
import { mountAppFrame } from '../../web/generated/react.mjs';
import type { NavHistoryStore } from '../../web/ui/frame/nav-history-hub';

vi.hoisted(() => {
  Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true,
    value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
});
vi.mock('../../web/generated/react.mjs', () => ({ mountAppFrame: vi.fn() }));

const mounts = ['appFrameMount', 'appFrameRailMount', 'appFrameHeaderMount', 'appFrameListMount', 'appFrameBodyMount',
  'appFrameSettingsNavMount', 'appFrameSettingsHeaderMount', 'appFrameSettingsBodyMount'];
const others = ['sideFace', 'sideMark', 'faceChats', 'faceChannels', 'railSearch', 'railRoutines', 'settingsView',
  'remoteTab', 'remotePanel', 'memoryTab', 'memoryPanel'];

beforeEach(() => {
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} })));
  document.body.innerHTML = `<main><div class="top"></div><div id="logFrame"></div></main>`
    + [...mounts, ...others].map(id => `<div id="${id}"></div>`).join('');
  history.replaceState(null, '', '#pleiad/chats');
  localStorage.clear();
});
afterEach(() => { vi.unstubAllGlobals(); document.body.replaceChildren(); document.documentElement.classList.remove('desktop'); });
test('desktop navigation buttons follow the hash history and stay usable with the keyboard', async () => {
  localStorage.clear();
  document.documentElement.classList.add('desktop');
  const store = createUiStore();
  store.setState(({ frame }) => ({ frame: { ...frame, areas: [{ id: 'pages', label: 'Pages', icon: null }] as never, pagesReady: true } }));
  const frame = setupFrame(store, {
    setSidebar: vi.fn(), getSettings: () => ({ isOpen: () => false, open: () => true, close() {} }),
    plusBrowser: null, loadPlusNavigation: vi.fn(async () => undefined),
    describeRoute: route => ({ kind: route.area === 'pages' ? 'page' : 'chat', title: route.area === 'pages' ? '公開準備' : '会話' }),
  } as never);
  frame.start({ nativeAlreadyRestored: true });
  await frame.navigate({ area: 'pages', path: ['p_public'] } as never);
  // ‹ › は画面枠（mountAppFrame）が記録の状態から描く。描き方は frame-nav-history-ui.test.tsx で確かめる
  const nav = (vi.mocked(mountAppFrame).mock.calls.at(-1)![2] as { navHistory: NavHistoryStore }).navHistory;
  expect(nav.getSnapshot()).toMatchObject({ desktop: true, canBack: true, canForward: false });
  history.back();
  await vi.waitFor(() => expect(location.hash).toBe('#pleiad/chats'));
  expect(nav.getSnapshot()).toMatchObject({ canBack: false, canForward: true });
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', altKey: true, bubbles: true, cancelable: true }));
  await vi.waitFor(() => expect(location.hash).toBe('#pleiad/pages/p_public'));
  expect(document.title).toBe('公開準備 · Pleiad');
  document.documentElement.classList.remove('desktop');
});

test('a popstate entry from before this launch does not revive the old back stack', () => {
  document.documentElement.classList.add('desktop');
  const store = createUiStore();
  const frame = setupFrame(store, {
    setSidebar: vi.fn(), getSettings: () => ({ isOpen: () => false, open: () => true, close() {} }),
    plusBrowser: null, loadPlusNavigation: vi.fn(async () => undefined),
  } as never);
  frame.start({ nativeAlreadyRestored: true });
  expect(frame.canGoBack()).toBe(false);
  history.replaceState({ pleiadNavIndex: 7 }, '', '#pleiad/chats');
  window.dispatchEvent(new PopStateEvent('popstate'));
  expect(frame.canGoBack()).toBe(false);
  expect(frame.canGoForward()).toBe(false);
});

test('a message link to a channel keeps the row target instead of restoring the old scroll position', async () => {
  document.body.insertAdjacentHTML('beforeend', '<div id="chFeed"><div class="ch-log"></div></div>');
  const feed = document.querySelector<HTMLElement>('#chFeed .ch-log')!;
  const applyRoute = vi.fn(async (next: unknown) => {
    // 実画面では、リンクで開いた流れは対象の行を出すために内容を張り直す。古い位置の上書きだけが分かるよう 0 にする
    feed.scrollTop = 0;
    return next;
  });
  const store = createUiStore();
  const frame = setupFrame(store, {
    setSidebar: vi.fn(), getSettings: () => ({ isOpen: () => false, open: () => true, close() {} }),
    getNativeNavigation: () => ({ applyRoute, invalidate() {} }),
    plusBrowser: null, loadPlusNavigation: vi.fn(async () => undefined),
    scrollers: () => ({ feed }),
  } as never);
  frame.start({ nativeAlreadyRestored: true });
  const channel = { area: 'channels', path: ['channel', 'c_1'] } as never;
  await frame.navigate(channel);
  feed.scrollTop = 123;
  await frame.navigate({ area: 'chats', path: [] } as never);
  await frame.navigate(channel, { postId: 'p_1' } as never);
  expect(applyRoute).toHaveBeenLastCalledWith(channel, expect.objectContaining({ postId: 'p_1' }));
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  expect(feed.scrollTop).toBe(0);

  feed.scrollTop = 456;
  await frame.navigate({ area: 'chats', path: [] } as never);
  await frame.navigate(channel, { navHistory: true } as never);
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  expect(feed.scrollTop).toBe(456);
});
