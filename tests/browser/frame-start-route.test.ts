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
});
afterEach(() => { vi.unstubAllGlobals(); document.body.replaceChildren(); });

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

test('a settings address that arrives while settings are open moves to the new row', async () => {
  const { frame, store } = startFrame();
  history.replaceState(null, '', '#pleiad/settings/memory');
  frame.startLocal();
  await vi.waitFor(() => expect(route(store)).toEqual({ area: 'settings', path: ['memory'] }));
  history.replaceState(null, '', '#pleiad/settings/general');
  window.dispatchEvent(new PopStateEvent('popstate'));
  await vi.waitFor(() => expect(route(store)).toEqual({ area: 'settings', path: ['remote'] }));
});
