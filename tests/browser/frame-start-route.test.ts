// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createUiStore } from '../../web/ui/data/ui-store.mjs';
import { setupFrame } from '../../web/frame-bridge.mjs';
import { setSettingContext } from '../../web/setting-shows.mjs';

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
});
afterEach(() => { vi.unstubAllGlobals(); document.body.replaceChildren(); setSettingContext({ screen: 'desktop', host: 'pc' }); });

function startFrame() {
  const store = createUiStore();
  const frame = setupFrame(store, {
    setSidebar: vi.fn(), getSettings: () => ({ isOpen: () => false, open: () => true, close() {} }),
    plusBrowser: null, loadPlusNavigation: vi.fn(async () => undefined),
  } as never);
  return { frame, store };
}
const route = store => store.getState().frame.route;

test('a settings address that arrives before the frame starts is opened instead of the first view', async () => {
  const { frame, store } = startFrame();
  history.replaceState(null, '', '#pleiad/settings/general');
  frame.startLocal();
  await vi.waitFor(() => expect(route(store)).toEqual({ area: 'settings', path: ['remote'] }));
});

test('after a workspace switch, the Channels face button opens the new workspace top instead of the previous bot', async () => {
  const store = createUiStore();
  const applyRoute = vi.fn(async (next: unknown) => next);
  const frame = setupFrame(store, {
    setSidebar: vi.fn(), getSettings: () => ({ isOpen: () => false, open: () => true, close() {} }),
    getNativeNavigation: () => ({ applyRoute, invalidate() {} }),
    plusBrowser: null, loadPlusNavigation: vi.fn(async () => undefined),
  } as never);
  frame.start({ nativeAlreadyRestored: true });
  const face = document.getElementById('sideFace')!;
  face.dataset.on = 'channels';
  frame.noteNative({ botId: 'b_personal' });
  face.dataset.on = 'chats';
  frame.noteNative({ sessionId: 's_personal' });
  document.dispatchEvent(new CustomEvent('pleiad:workspace-switched', { detail: { workspaceId: 'acme', switchId: 1 } }));
  document.getElementById('faceChannels')!.click();
  await vi.waitFor(() => expect(applyRoute).toHaveBeenCalled());
  expect(applyRoute.mock.calls.at(-1)?.[0]).toEqual({ area: 'channels', path: [] });
});

test('a settings address that arrives while settings are open moves to the new row', async () => {
  const { frame, store } = startFrame();
  history.replaceState(null, '', '#pleiad/settings/memory');
  frame.startLocal();
  await vi.waitFor(() => expect(route(store)).toEqual({ area: 'settings', path: ['memory'] }));
  history.replaceState(null, '', '#pleiad/settings/general');
  window.dispatchEvent(new PopStateEvent('popstate'));
  await vi.waitFor(() => expect(route(store)).toEqual({ area: 'settings', path: ['remote'] }));
});

test('back from settings restores the page scroll position captured before settings opened', async () => {
  document.body.insertAdjacentHTML('beforeend', '<div id="appAreaView"><div class="wp-scroll"></div></div>');
  const page = document.querySelector<HTMLElement>('#appAreaView .wp-scroll')!;
  const store = createUiStore();
  store.setState(({ frame }) => ({ frame: { ...frame, areas: [{ id: 'pages', label: 'Pages', icon: null }] as never, pagesReady: true } }));
  let settingsOpen = false;
  const settings = {
    isOpen: () => settingsOpen,
    open: vi.fn(() => { settingsOpen = true; page.scrollTop = 0; return true; }),
    close: vi.fn(() => { settingsOpen = false; }),
  };
  const frame = setupFrame(store, {
    setSidebar: vi.fn(), getSettings: () => settings,
    plusBrowser: null, loadPlusNavigation: vi.fn(async () => undefined),
    // 読み位置を覚える動く部分は、呼び出し側（client-wire/frame.mjs）が渡す
    scrollers: () => ({ page }),
  } as never);
  frame.startLocal();
  await frame.navigate({ area: 'pages', path: ['p_public'] } as never);
  page.scrollTop = 94;
  await frame.navigate({ area: 'settings', path: ['remote'] } as never);
  expect(page.scrollTop).toBe(0);
  history.replaceState(null, '', '#pleiad/pages/p_public');
  window.dispatchEvent(new PopStateEvent('popstate'));
  await vi.waitFor(() => expect(route(store)).toEqual({ area: 'pages', path: ['p_public'] }));
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  expect(page.scrollTop).toBe(94);
});

test('クラウドで出ないページの住所を開くと、近いページへ移り住所も書き換える', async () => {
  setSettingContext({ screen: 'desktop', host: 'cloud' });
  document.body.insertAdjacentHTML('beforeend', '<button id="instructionsTab"></button>');
  const { frame, store } = startFrame();
  history.replaceState(null, '', '#pleiad/settings/services');
  const length = history.length;
  frame.start();
  await vi.waitFor(() => expect(location.hash).toBe('#pleiad/settings/instructions'));
  expect(route(store)).toEqual({ area: 'settings', path: ['instructions'] });
  expect(history.length).toBe(length);
});
