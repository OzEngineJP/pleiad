// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createUiStore } from '../../web/ui/data/ui-store.mjs';
import { setupFrame } from '../../web/frame-bridge.mjs';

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
  const back = document.querySelector<HTMLButtonElement>('.fnh-back')!;
  const forward = document.querySelector<HTMLButtonElement>('.fnh-fwd')!;
  expect(back).toBeTruthy();
  expect(back.getAttribute('aria-disabled')).toBe('false');
  history.back();
  await vi.waitFor(() => expect(location.hash).toBe('#pleiad/chats'));
  expect(forward.getAttribute('aria-disabled')).toBe('false');
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', altKey: true, bubbles: true, cancelable: true }));
  await vi.waitFor(() => expect(location.hash).toBe('#pleiad/pages/p_public'));
  expect(document.title).toBe('公開準備 · Pleiad');
  document.documentElement.classList.remove('desktop');
});
