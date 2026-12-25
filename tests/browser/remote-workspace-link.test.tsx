// @vitest-environment jsdom
// 設定 ›「ホストと端末」の「ワークスペース設定」の行は、行き先の設定のページを開けるときだけ出る。
// 開けるかの判定は画面の枠のもの（web/frame-bridge.mjs）なので、枠と登録する項目は本物を使う。
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { setupFrame } from '../../web/frame-bridge.mjs';
import { workspaceHostsLink } from '../../web/plus-settings-contract.mjs';
import { createRemoteSettings } from '../../web/remote-settings-source.mjs';
import { createUiStore } from '../../web/ui/data/ui-store.mjs';
import { desktopSettingsEntries } from '../../web/ui/frame/desktopSettings';
import { RemoteSettings } from '../../web/ui/frame/settings/RemoteSettings';

vi.hoisted(() => {
  Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true,
    value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
});
vi.mock('../../web/generated/react.mjs', () => ({ mountAppFrame: vi.fn() }));

const frameIds = ['appFrameMount', 'appFrameRailMount', 'appFrameHeaderMount', 'appFrameListMount', 'appFrameBodyMount',
  'appFrameSettingsNavMount', 'appFrameSettingsHeaderMount', 'appFrameSettingsBodyMount', 'sideFace', 'sideMark',
  'faceChats', 'faceChannels', 'railSearch', 'railRoutines', 'settingsView'];
beforeEach(() => {
  document.body.innerHTML = '<main><div class="top"></div><div id="logFrame"></div></main>'
    + frameIds.map(id => `<div id="${id}"></div>`).join('');
});
afterEach(() => { cleanup(); document.body.replaceChildren(); });

const t = (key: string) => key;
const signedOut = { available: true, signedIn: false };
const signedIn = { available: true, signedIn: true, account: { email: 'test@example.invalid' } };
const label = 'settings.remote.relays.workspaceHost';

test('the workspace host row appears only while its settings page can be opened', async () => {
  const store = createUiStore();
  const frame = setupFrame(store, {
    setSidebar: vi.fn(), getSettings: () => ({ isOpen: () => false, open: () => true, close() {} }),
    plusBrowser: null, loadPlusNavigation: vi.fn(async () => undefined),
  } as never);
  const settings = desktopSettingsEntries({ plus: { source: {}, openExternal: vi.fn() } as never }, t);
  store.setState(({ frame }) => ({ frame: { ...frame, settings } }));
  frame.plus(signedOut);
  const openSettings = vi.fn();
  const source = createRemoteSettings({
    request: vi.fn(async (command: string) => command === 'plusStatus' ? signedOut : { enabled: false, pairing: { requests: [] }, plus: {}, devices: [], revoked: [] }),
    workspaceHosts: workspaceHostsLink(frame, openSettings),
  });
  source.setHostScreen(true);
  const view = render(<RemoteSettings source={source} t={t} />);
  await act(async () => {});
  // 行が無いときは、行を入れる箱も残さない
  const boxes = () => view.container.querySelectorAll('.hs-sub').length;
  const signedOutBoxes = boxes();
  expect(screen.queryByText(label)).toBeNull();

  act(() => { frame.plus(signedIn); });
  expect(screen.getByText(label)).toBeDefined();
  expect(boxes()).toBe(signedOutBoxes + 1);
  fireEvent.click(screen.getByRole('button', { name: 'settings.remote.relays.workspaceLink' }));
  expect(openSettings).toHaveBeenCalledWith('workspace', []);

  act(() => { frame.plus(signedOut); });
  expect(screen.queryByText(label)).toBeNull();
  expect(boxes()).toBe(signedOutBoxes);
});
