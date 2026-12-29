// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { AppFrame, type AppFrameProps, type FrameOutlets, type FrameSectionProps } from '../../web/ui/frame/AppFrame';
import { createInputSettings, createNotificationSettings } from '../../web/ui/data/desktop-settings.mjs';
import { createSettingsConnection } from '../../web/ui/data/settings-connection.mjs';
import { createSecretStorageWatch } from '../../web/ui/data/secret-storage-watch.mjs';
import { watchSettingTabs } from '../../web/ui/frame/desktopSettings';
import { createBrowserSettings } from '../../web/ui/data/browser-settings.mjs';
import { createDeviceSettings } from '../../web/ui/data/device-settings.mjs';
import { configurePreviewConfirmation, confirmedPreview, receivePreviewViolation, releaseConfirmedPreview } from '../../web/preview-confirm.mjs';
import { createPlusSettings } from '../../web/plus-settings-source.mjs';
import { createUsageSource } from '../../web/usage-source.mjs';
import { createRemoteSettings } from '../../web/remote-settings-source.mjs';
import { settingsPages } from '../../web/frame-settings.mjs';
import { currentFrameRoute } from '../../web/frame-routes.mjs';
import { plusSettingsEntries, type PlusSettingsContext, type PlusSettingsContract, type PlusSettingsHandlers } from '../../web/ui/frame/PlusSettingsEntry';
import type { SettingsEntry } from '../../web/ui/frame/types';
import { useSettingScope } from '../../web/ui/frame/settings-scope';

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} })));
  if (!HTMLDialogElement.prototype.showModal) {
    HTMLDialogElement.prototype.showModal = function showModal() { this.setAttribute('open', ''); };
    HTMLDialogElement.prototype.close = function close() { this.removeAttribute('open'); };
  }
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); document.body.replaceChildren(); });

function renderFrame(changes: Partial<AppFrameProps> = {}) {
  const outlets = Object.fromEntries(['rail', 'header', 'list', 'body', 'settingsNav', 'settingsHeader', 'settingsBody']
    .map(name => [name, document.body.appendChild(document.createElement('div'))])) as FrameOutlets;
  const props: AppFrameProps = {
    outlets, route: { area: 'chats', path: [] }, areas: [], settings: [],
    plus: { available: true, connected: false, email: '', operator: false }, pagesReady: true, listOpen: true, narrow: true,
    translate: key => key, onNavigate: vi.fn(), onExternal: vi.fn(), onListChange: vi.fn(), ...changes,
  };
  const view = render(<AppFrame {...props} />);
  return { props, update: (state: Partial<AppFrameProps>) => view.rerender(<AppFrame {...props} {...state} />) };
}

const signedIn = { available: true, connected: true, email: 'test@example.invalid', operator: false };

test('the rail shows Pages only while signed in to Pleiad Plus', () => {
  const { update } = renderFrame();
  const names = () => within(screen.getByRole('tablist')).getAllByRole('tab').map(tab => tab.getAttribute('data-area'));
  expect(names()).toEqual(['chats', 'channels', 'settings']);
  update({ plus: signedIn });
  expect(names()).toEqual(['chats', 'channels', 'pages', 'settings']);
  update({ plus: { ...signedIn, connected: false, email: '' } });
  expect(names()).toEqual(['chats', 'channels', 'settings']);
});

test('a Pages area that does not need Plus stays in the rail signed out, once this screen can reach the pages', () => {
  const pages = { id: 'pages', label: 'Pages', icon: null, requiresPlus: false };
  const { update } = renderFrame({ areas: [pages], pagesReady: false });
  const names = () => within(screen.getByRole('tablist')).getAllByRole('tab').map(tab => tab.getAttribute('data-area'));
  expect(names()).toEqual(['chats', 'channels', 'settings']);
  update({ pagesReady: true });
  expect(names()).toEqual(['chats', 'channels', 'pages', 'settings']);
});

test('the rail keeps Pages on every screen the person moves to while signed in', () => {
  const { update } = renderFrame({ plus: signedIn, route: { area: 'pages', path: [] } });
  const names = () => within(document.querySelector<HTMLElement>('#sideRail')!).getAllByRole('tab').map(tab => tab.getAttribute('data-area'));
  for (const route of [{ area: 'chats', path: [] }, { area: 'channels', path: [] }, { area: 'settings', path: ['connections'] }, { area: 'pages', path: [] }]) {
    update({ plus: signedIn, route });
    expect(names()).toEqual(['chats', 'channels', 'pages', 'settings']);
  }
});

test('the rail keeps Pages out, even signed in, until this screen can reach the Plus pages', () => {
  const { update } = renderFrame({ pagesReady: false });
  const names = () => within(screen.getByRole('tablist')).getAllByRole('tab').map(tab => tab.getAttribute('data-area'));
  update({ plus: signedIn });
  expect(names()).toEqual(['chats', 'channels', 'settings']);
  update({ plus: signedIn, pagesReady: true });
  expect(names()).toEqual(['chats', 'channels', 'pages', 'settings']);
});

test('the rail uses one Tab stop and arrows move focus before activation', () => {
  const { props } = renderFrame({ plus: signedIn });
  const tabs = within(screen.getByRole('tablist')).getAllByRole('tab');
  // 札は チャット・ボット・ページ・設定 の 4 つ。アカウントは札ではなく、列のいちばん下の丸（AccountMenu）にある
  expect(tabs.map(tab => tab.tabIndex)).toEqual([0, -1, -1, -1]);
  expect(tabs.map(tab => tab.id)).toEqual(['faceChats', 'faceChannels', 'facePages', 'settings']);
  fireEvent.keyDown(tabs[0], { key: 'ArrowDown' });
  expect(document.activeElement).toBe(tabs[1]);
  expect(tabs[0].getAttribute('aria-selected')).toBe('true');
  expect(props.onNavigate).not.toHaveBeenCalled();
  fireEvent.click(tabs[1]);
  expect(props.onNavigate).toHaveBeenCalledWith({ area: 'channels', path: [] });
});

test('the Plus page reads only after opening and uses the shared account source', async () => {
  const status = { signedIn: true, account: { email: 'person@example.invalid', status: 'free' }, host: { state: 'taken' } };
  const request = vi.fn(async (command: string) => command === 'plusStatus' ? status : null);
  const source = createPlusSettings({ request });
  const subscribe = source.subscribe;
  const unsubscribe = vi.fn();
  source.subscribe = listener => { const stop = subscribe(listener); return () => { stop(); unsubscribe(); }; };
  const { props, update } = renderFrame({
    desktopSettings: { plus: { source, openExternal: vi.fn() } } });
  fireEvent.click(screen.getByRole('button', { name: 'settings.nav.profile' }));
  expect(props.onNavigate).toHaveBeenCalledWith({ area: 'settings', path: ['profile'] });
  expect(request).not.toHaveBeenCalled();
  update({ route: { area: 'settings', path: ['profile'] } });
  expect(await screen.findByText('person@example.invalid', {}, { timeout: 5000 })).toBeDefined();
  expect(request).toHaveBeenCalledWith('plusStatus', { refresh: true });
  fireEvent.click(screen.getByRole('button', { name: 'settings.plus.rebind' }));
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'settings.plus.cancel' }));
  fireEvent.click(screen.getByRole('button', { name: 'settings.plus.rebindYes' }));
  expect(request).toHaveBeenCalledWith('plusHostRebind');
  await act(async () => {});
  update({ route: { area: 'chats', path: [] } });
  expect(unsubscribe).toHaveBeenCalledOnce();
});

test('the plugin page reads nothing until opened, then only the open tab reads, and host updates are released on close', async () => {
  const stop = vi.fn();
  const subscribe = vi.fn(() => stop);
  const request = vi.fn(async (command: string) => {
    if (command === 'docMatrix') return { agents: ['claude'], rows: [] };
    return new Promise(() => {});
  });
  const { props, update } = renderFrame({ desktopSettings: { context: { request, subscribe } } });
  fireEvent.click(screen.getByRole('button', { name: 'settings.nav.plugins' }));
  expect(props.onNavigate).toHaveBeenCalledWith({ area: 'settings', path: ['plugins'] });
  expect(request).not.toHaveBeenCalled();
  expect(subscribe).not.toHaveBeenCalled();
  update({ route: { area: 'settings', path: ['plugins', 'skills'] } });
  expect(await screen.findByText('settings.plugins.skillsEmpty', {}, { timeout: 5000 })).toBeDefined();
  const body = within(props.outlets.settingsBody);
  expect(body.getAllByRole('tab').map(tab => tab.textContent))
    .toEqual(['instructions', 'skills', 'mcp', 'hooks', 'outside'].map(tab => `settings.tab.${tab}`));
  expect(body.getByRole('tab', { selected: true }).textContent).toBe('settings.tab.skills');
  // 開いているタブの画面だけが読む。書き込みの命令は 1 つも出ない
  const issued = () => [...new Set(request.mock.calls.map(call => String(call[0])))];
  expect(issued()).toContain('docMatrix');
  expect(issued()).not.toContain('plyInstructions');
  expect(issued().filter(command => /^(set|save|delete|rename|revert|repair|remove|mcpAuth)/.test(command))).toEqual([]);
  expect(props.outlets.settingsBody.querySelector('.cx-add')).toBeNull();
  fireEvent.click(body.getByRole('tab', { name: 'settings.tab.instructions' }));
  expect(props.onNavigate).toHaveBeenLastCalledWith({ area: 'settings', path: ['plugins', 'instructions'] });
  update({ route: { area: 'settings', path: ['plugins', 'instructions'] } });
  await waitFor(() => expect(issued()).toContain('plyInstructions'));
  expect(subscribe).toHaveBeenCalled();
  update({ route: { area: 'chats', path: [] } });
  expect(stop).toHaveBeenCalledTimes(subscribe.mock.calls.length);
});

test('the plugin page has one scope switch that stays as chosen across its tabs; with no folder each tab says so', async () => {
  const request = vi.fn(async (command: string) => {
    if (command === 'docMatrix') return { agents: ['claude'], rows: [] };
    if (command === 'plyInstructions') return { items: [], agents: [], routing: true, total: 0 };
    return new Promise(() => {});
  });
  const invoke = vi.fn(async (op: string) => (op === 'settings.get' ? { value: {} } : { ok: true }));
  const { props, update } = renderFrame({
    route: { area: 'settings', path: ['plugins', 'skills'] },
    desktopSettings: { context: { request, subscribe: () => () => {} }, scope: { invoke, recentFolders: () => [] } },
  });
  const lane = () => props.outlets.settingsBody.querySelector<HTMLElement>('.settings-lane')!;
  await screen.findByText('settings.plugins.skillsEmpty', {}, { timeout: 5000 });
  const seg = () => [...lane().querySelectorAll<HTMLButtonElement>('.settings-page-title > .settings-scope-bar .scope-header-bar-seg button')];
  // アカウント・この PC・フォルダーの 3 つ。最初はこの PC
  expect(seg().map(b => b.getAttribute('aria-pressed'))).toEqual(['false', 'true', 'false']);
  expect(lane().querySelectorAll('.settings-scope-bar')).toHaveLength(1);
  const askedHost = request.mock.calls.filter(call => call[0] === 'docMatrix').map(call => (call[1] as { cwd?: string } | undefined)?.cwd);
  expect(askedHost.every(cwd => cwd === undefined)).toBe(true);
  // フォルダーが 1 つも無い範囲: タブを替えても範囲はそのままで、どのタブも「フォルダーが無い」と出し、フォルダーは読まない
  const before = request.mock.calls.length;
  fireEvent.click(seg()[2]);
  for (const tab of ['skills', 'instructions', 'mcp', 'hooks']) {
    update({ route: { area: 'settings', path: ['plugins', tab] } });
    await waitFor(() => expect(lane().textContent).toContain('settings.plugins.noFolder'));
    expect(seg().map(b => b.getAttribute('aria-pressed'))).toEqual(['false', 'false', 'true']);
  }
  expect(lane().querySelectorAll('.settings-scope-bar')).toHaveLength(1);
  expect(request.mock.calls.slice(before).filter(call => call[1] && (call[1] as { cwd?: string }).cwd)).toEqual([]);
});

test('opening a plugin screen with a folder in the route lands on the folder range at that folder, and the screens read at that folder', async () => {
  const request = vi.fn(async (command: string) => {
    if (command === 'docMatrix') return { agents: ['claude'], rows: [] };
    if (command === 'plyInstructions') return { items: [], agents: [], routing: true, total: 0 };
    return new Promise(() => {});
  });
  const invoke = vi.fn(async (op: string) => (op === 'settings.get' ? { value: {} } : { ok: true }));
  renderFrame({
    // 前の住所（設定 › 外部 MCP）でも、プラグインの外部 MCP のタブが開く
    route: currentFrameRoute({ area: 'settings', path: ['mcp', 'folder', encodeURIComponent('D:/work/app')] }),
    desktopSettings: { context: { request, subscribe: () => () => {} }, scope: { invoke, recentFolders: () => [] } },
  });
  expect(screen.getByRole('tab', { name: 'settings.tab.mcp' }).getAttribute('aria-selected')).toBe('true');
  const seg = () => [...document.querySelectorAll<HTMLButtonElement>('.settings-scope-bar .scope-header-bar-seg button')];
  await waitFor(() => expect(seg().map(b => b.getAttribute('aria-pressed'))).toEqual(['false', 'false', 'true']));
  await waitFor(() => expect(request.mock.calls.some(call => JSON.stringify(call[1] ?? {}).includes('D:/work/app'))).toBe(true));
});

test('remote settings fetch on open and release nothing global when the body closes', async () => {
  const status = { enabled: true, connection: { state: 'connected' }, pairing: { requests: [] }, devices: [] };
  const request = vi.fn(async (command: string) => command === 'remoteStatus' ? status : { available: true });
  const source = createRemoteSettings({ request });
  source.setHostScreen(true);
  try {
    const { props, update } = renderFrame({ desktopSettings: { remote: source } });
    expect(request).not.toHaveBeenCalled();
    update({ route: { area: 'settings', path: ['remote'] } });
    await waitFor(() => expect(within(props.outlets.settingsBody).getByRole('switch', { name: 'settings.remote.allow' })).toBeDefined(), { timeout: 5000 });
    // 状態を取りに行くのは、本体が付いた直後の effect。スイッチが出た描画と同じ瞬間には間に合わないことがあるので待つ
    await waitFor(() => expect(request).toHaveBeenCalledWith('remoteStatus'), { timeout: 5000 });
    update({ route: { area: 'chats', path: [] } });
    expect(props.outlets.settingsBody.querySelector('.hs-section')).toBeNull();
  } finally {
    source.dispose();
  }
});

function fakeConnections() {
  const detach = vi.fn();
  const openAgent = vi.fn();   // 開く依頼（controller の revealAgentConns）
  const subscribe = vi.fn(() => detach);
  const agent = { id: 'codex', label: 'Codex' };
  const fakeStore = () => ({ subscribe: () => () => {}, state: { version: 0 }, openAgent: '' });
  const connections = {
    read: () => ({ backends: [agent], auth: new Map([[agent.id, { cliPath: 'codex', installed: true }]]),
      authNote: new Map(), logoutNote: new Map(), authUrl: new Map() }),
    subscribe, rowAgent: (backend: typeof agent) => backend,
    agentRows: {
      on: {}, copied: new Set(), termsUrl: 'https://example.test/terms',
      plan: () => ({ near: null }), bodyOf: () => 'ok',
    },
    isRemote: () => false, plusSignedIn: () => false, openPlusPage: vi.fn(),
    conn: {
      openAgent: '', addOpen: '', logoutAsking: '', loggingOut: new Set<string>(),
      connCounts: vi.fn(), askConnLists: vi.fn(), askLogout: vi.fn(), toggleAgentConn: vi.fn(),
      revealAgentConns: openAgent, closeAgentConns: vi.fn(), connIsDefault: vi.fn(() => false),
      adding: vi.fn(() => false), login: vi.fn(), setConnDefault: vi.fn(), addEnding: vi.fn(),
    },
    stores: { claudeAccounts: fakeStore(), agentAccounts: fakeStore(), compatEndpoints: fakeStore() },
    checkAuthNow: vi.fn(), submitCode: vi.fn(),
    focusTargets: { auth: null, logout: null },
  };
  return { detach, openAgent, subscribe, connections };
}

test('the agent settings route attaches the requested agent and rechecks without a legacy button', async () => {
  const { detach, openAgent, subscribe, connections } = fakeConnections();
  const recheck = vi.fn().mockRejectedValueOnce(new Error('Check failed'));
  const { update } = renderFrame({ desktopSettings: { setup: { connections, recheck } } });
  expect(subscribe).not.toHaveBeenCalled();
  update({ route: { area: 'settings', path: ['connections', 'agents', 'codex'] } });
  const button = await screen.findByRole('button', { name: 'settings.agents.recheck' }, { timeout: 5000 });
  expect(openAgent).toHaveBeenCalledWith('codex');
  update({ route: { area: 'settings', path: ['connections', 'agents', 'codex', 'account', 'one'] } });
  await waitFor(() => expect(openAgent).toHaveBeenCalledWith('codex', 'one'));
  expect(document.querySelector('#authSec [data-agent="codex"] .agent-path')?.textContent).toBe('codex');
  fireEvent.click(button);
  expect(await screen.findByText('Check failed')).toBeDefined();
  update({ route: { area: 'chats', path: [] } });
  expect(detach).toHaveBeenCalledOnce();
});

test('API keys are read on open and their event callback stops after leaving the page', async () => {
  let notify: (event: object) => void = () => {};
  const stop = vi.fn();
  const subscribe = vi.fn(listener => { notify = listener; return stop; });
  const request = vi.fn(async (_command: string, params: { op: string }) => params.op === 'apiKeys.list'
    ? { keys: [{ id: 'key', label: 'Local provider', provider: 'custom', uses: [] }] }
    : { rows: [{ id: 'key', kind: 'apiKey', layer: 'host', label: 'Local provider', provider: 'custom', note: '', env: null, by: 'user', uses: [] }] });
  const { props, update } = renderFrame({ desktopSettings: { apiKeys: { request, subscribe } } });
  expect(request).not.toHaveBeenCalled();
  update({ route: { area: 'settings', path: ['secrets'] } });
  const region = await screen.findByRole('region', { name: 'settings.nav.secrets' });
  expect(await within(region).findByText('Local provider')).toBeDefined();
  expect(props.outlets.settingsBody.querySelectorAll('#secretsPanel')).toHaveLength(1);
  expect(request).toHaveBeenCalledTimes(2);
  await act(async () => notify({ type: 'secretsChanged' }));
  expect(request).toHaveBeenCalledTimes(4);
  update({ route: { area: 'chats', path: [] } });
  expect(stop).toHaveBeenCalledOnce();
  notify({ type: 'secretsChanged' });
  expect(request).toHaveBeenCalledTimes(4);
});

// 暗号化できない起動の表示（承認済み 2026-12-04）: ページの先頭の警告・設定の一覧の ⚠・原因別の直し方。暗号化できているときは何も出さない
async function renderApiKeys(storage: object | null) {
  const request = vi.fn(async (_command: string, params: { op: string }) => params.op === 'apiKeys.list'
    ? { keys: [], storage }
    : { rows: [] });
  const watch = createSecretStorageWatch({ request, subscribe: () => () => {} });
  const { update } = renderFrame({ desktopSettings: { apiKeys: { request, subscribe: () => () => {}, storage: watch } } });
  update({ route: { area: 'settings', path: ['secrets'] } });
  await act(async () => { await Promise.resolve(); });
}

test.each([
  ['noKeyring', 'secrets.unencrypted.noKeyring', 'secrets.unencrypted.fixKeyring', 'secrets.unencrypted.fixDesktop'],
  ['noElectron', 'secrets.unencrypted.noElectron', 'secrets.unencrypted.fixDesktop', 'secrets.unencrypted.fixKeyring'],
  ['unavailable', 'secrets.unencrypted.unavailable', null, 'secrets.unencrypted.fixKeyring'],
  ['pending', 'secrets.unencrypted.unavailable', null, 'secrets.unencrypted.fixDesktop'],
])('unencrypted storage (%s) shows the warning, the list mark and only its own fix', async (cause, why, fix, otherFix) => {
  await renderApiKeys({ encrypted: false, backend: 'plain', reason: 'x', cause });
  await waitFor(() => expect(document.querySelector('.secrets-storage')).not.toBeNull());
  const status = document.querySelector('.secrets-storage') as HTMLElement;
  expect(status.getAttribute('role')).toBe('status');
  expect(status.textContent).toContain('secrets.unencrypted.heading');
  expect(status.textContent).toContain(why);
  if (fix) expect(status.textContent).toContain(fix);
  expect(status.textContent).not.toContain(otherFix);
  if (!fix) expect(status.querySelectorAll('p')).toHaveLength(2);
  const nav = screen.getByRole('button', { name: 'settings.nav.secretsUnencrypted' });
  expect(nav.querySelector('.setting-warn-mark')).not.toBeNull();
});

test('the frame is told to redraw when the storage state arrives after the settings page opened', async () => {
  const request = vi.fn(async () => ({ keys: [], storage: { encrypted: false, backend: 'plain', cause: 'noKeyring' } }));
  const storage = createSecretStorageWatch({ request, subscribe: () => () => {} });
  const changed = vi.fn();
  const stop = watchSettingTabs({ apiKeys: { request, subscribe: () => () => {}, storage } }, changed);
  expect(changed).not.toHaveBeenCalled();
  await waitFor(() => expect(changed).toHaveBeenCalledOnce());
  stop();
});

test('the storage watch reads again when the host connects after the first try failed', async () => {
  let notify: (frame: object) => void = () => {};
  const storage = { encrypted: false, backend: 'plain', cause: 'noKeyring' };
  const request = vi.fn()
    .mockRejectedValueOnce(new Error('not connected'))
    .mockResolvedValue({ keys: [], storage });
  const watch = createSecretStorageWatch({ request, subscribe: listener => { notify = listener; return () => {}; } });
  const changed = vi.fn();
  watch.subscribe(changed);
  await act(async () => { await Promise.resolve(); });
  expect(watch.getSnapshot()).toBeNull();
  await act(async () => notify({ kind: 'ready' }));
  expect(watch.getSnapshot()).toEqual(storage);
  expect(changed).toHaveBeenCalledOnce();
  await act(async () => notify({ kind: 'ready' }));
  expect(request).toHaveBeenCalledTimes(2);
});

test('encrypted storage shows no warning and no list mark', async () => {
  await renderApiKeys({ encrypted: true, backend: 'os', reason: '' });
  await screen.findByRole('region', { name: 'settings.nav.secrets' });
  expect(document.querySelector('.secrets-storage')).toBeNull();
  expect(screen.queryByRole('button', { name: 'settings.nav.secretsUnencrypted' })).toBeNull();
  expect(document.body.textContent).not.toContain('secrets.unencrypted.heading');
  expect(document.querySelector('.settings-link .setting-warn-mark')).toBeNull();
});

test('the registered list and body share the route and the list can close the narrow drawer', () => {
  const { props } = renderFrame({
    route: { area: 'pages', path: ['first'] },
    areas: [{ id: 'pages', label: 'Pages', icon: null,
      List: ({ navigate, closeList }: FrameSectionProps) => <button onClick={() => { navigate(['second']); closeList(); }}>Open second</button>,
      Body: ({ path }: FrameSectionProps) => <p>{path[0]}</p>,
    }],
  });
  expect(screen.getByRole('tabpanel').textContent).toContain('first');
  fireEvent.click(screen.getByRole('button', { name: 'Open second' }));
  expect(props.onNavigate).toHaveBeenCalledWith({ area: 'pages', path: ['second'] });
  expect(props.onListChange).toHaveBeenCalledWith(false);
});

test('a list row can pass the destination host to the route change, and omits it otherwise', () => {
  const { props } = renderFrame({
    route: { area: 'chats', path: [] },
    areas: [{ id: 'chats', label: 'Chats', icon: null,
      List: ({ navigate }: FrameSectionProps) => <>
        <button onClick={() => navigate(['s_dup'], { hostId: 'hostownzzzzzzzzzzzzl56od73' })}>Open local</button>
        <button onClick={() => navigate(['s_plain'])}>Open plain</button>
      </>,
      Body: ({ path }: FrameSectionProps) => <p>{path[0]}</p>,
    }],
  });
  fireEvent.click(screen.getByRole('button', { name: 'Open local' }));
  expect(props.onNavigate).toHaveBeenLastCalledWith({ area: 'chats', path: ['s_dup'] }, { hostId: 'hostownzzzzzzzzzzzzl56od73' });
  fireEvent.click(screen.getByRole('button', { name: 'Open plain' }));
  expect(props.onNavigate).toHaveBeenLastCalledWith({ area: 'chats', path: ['s_plain'] });
});

// 見出しのアイコンのボタン（一覧を閉じる。通知のベルは無く、通知はレールの画面）は、印の svg をボタンの直下に置く。span で包むと字の行の下の線に乗り、
// 題の字より 2〜3px 上に見える（React へ移したときに一度戻った。12-02 のオーナーの報告）
test('the list header icon buttons hold their icons directly, so they line up with the title', () => {
  const { props, update } = renderFrame({ plus: signedIn });
  for (const area of ['chats', 'channels', 'pages', 'settings']) {
    update({ plus: signedIn, route: { area, path: area === 'settings' ? ['connections'] : [] } });
    const header = props.outlets.header.querySelector('header')!;
    const buttons = [...header.querySelectorAll('.btn-icon')];
    expect(buttons.map(button => button.id)).toEqual(['closeSidebar']);
    for (const button of buttons) {
      const icons = [...button.querySelectorAll('svg')];
      expect(icons.length).toBeGreaterThan(0);
      for (const icon of icons) expect(icon.parentElement, `${area} #${button.id}`).toBe(button);
    }
    expect([...header.querySelectorAll('#closeSidebar > svg')].map(icon => icon.getAttribute('class'))).toEqual(['i ic-side', 'i ic-x']);
  }
});

test('the browser fallback splits account and workspace, keeping usage and storage out of account and hiding members/admin for personal workspaces', async () => {
  // 契約が無いときのフォールバック: アカウントにはアカウント情報だけ、使用量・ストレージ・組織はワークスペースへ置く
  const plusSections = vi.fn();
  const { props, update } = renderFrame({ route: { area: 'settings', path: ['profile'] } });
  const open = async (panelId: string, name: string | RegExp) => {
    fireEvent.click(within(props.outlets.settingsBody.querySelector(panelId) as HTMLElement).getByRole('button', { name }));
    await act(async () => {});
  };
  // ログインしていなければ、アカウント・ワークスペースの左の項目を出さない
  expect(screen.queryByRole('button', { name: 'settings.nav.profile' })).toBeNull();
  update({ plus: { ...signedIn, operator: true, settings: { organizationName: 'Production team', personalBilling: true, organizationBilling: true, storageEnabled: true } }, plusSections });
  const accountPage = props.outlets.settingsBody.querySelector('#profilePanel')!;
  expect(accountPage).not.toBeNull();
  expect(screen.getByRole('heading', { level: 3 }).textContent).toBe('settings.nav.profile');
  expect([...accountPage.children].map(section => section.id)).toEqual(['plusAccount', 'plusOperator']);
  expect(within(accountPage as HTMLElement).getByText('test@example.invalid')).toBeDefined();
  expect(accountPage.querySelector('#plusThisPc')).toBeNull();
  // アカウントに使用量・ストレージ・組織は出さない
  expect(accountPage.querySelector('[data-plus-entry="billing"]')).toBeNull();
  expect(accountPage.querySelector('[data-plus-entry="storage"]')).toBeNull();
  expect(accountPage.querySelector('[data-plus-entry="organization"]')).toBeNull();
  await open('#profilePanel', 'app.frame.operator');
  expect(props.onExternal).toHaveBeenLastCalledWith('https://account.pleiad.dev/admin/tenant-billing');

  // ワークスペース（組織）: 基本情報・メンバー・ホストと連携・共有ポリシー・使用量・ストレージ・管理のすべてが出る
  const ws = (kind: 'personal' | 'organization', role = 'owner') => ({
    // 本物のストアと同じく、変わらない間は同じ状態の参照を返す（毎回作り直すと useSyncExternalStore が止まらない）
    getState: (state => () => state)({
      status: 'ready' as const, current: kind === 'personal' ? 'ws-p' : 'ws-o',
      items: [{ id: kind === 'personal' ? 'ws-p' : 'ws-o', name: kind === 'personal' ? "Sato's workspace" : 'Production team', kind, role, group: kind, writable: role !== 'guest' }],
      failed: false,
    }),
    subscribe: () => () => {},
    scope: { getSnapshot: () => 0, subscribe: () => () => {} },
    refresh: async () => {}, ready: async () => {}, select: async () => {}, create: async () => {},
  });
  update({
    route: { area: 'settings', path: ['workspace'] },
    plus: { ...signedIn, settings: { organizationName: 'Production team', personalBilling: true, organizationBilling: true, storageEnabled: true } },
    plusSections,
    workspaces: ws('organization'),
  });
  const wsPage = props.outlets.settingsBody.querySelector('#workspacePanel') as HTMLElement;
  expect([...wsPage.querySelectorAll<HTMLElement>('[data-workspace-group]')].map(el => el.dataset.workspaceGroup))
    .toEqual(['overview', 'members', 'hosts', 'policy', 'usage', 'storage', 'admin']);
  // ワークスペースのまとまりの見出しと上の帯に、開いているワークスペース名が出る
  const workspaceHeading = () => props.outlets.settingsNav.querySelector('[data-settings-group="workspace"] > h2')!.textContent;
  expect(workspaceHeading()).toBe('Production team');
  expect(props.outlets.settingsHeader.querySelector('.settings-top-workspace')?.textContent).toBe('Production team');
  await open('#workspacePanel', 'app.frame.storage');
  expect(plusSections).toHaveBeenLastCalledWith('storage', undefined, 'ws-o');
  await open('#workspacePanel', /settings\.plus\.organizationBilling/);
  expect(plusSections).toHaveBeenLastCalledWith('billing', 'organization', 'ws-o');
  await open('#workspacePanel', /^app\.frame\.organization/);
  expect(plusSections).toHaveBeenLastCalledWith('organization', 'organization', 'ws-o', undefined);
  // 各グループの「Pleiad Plus で管理」は、組織の設定のその節を名指しで開く（管理は、監査ログとシングルサインオンがある共有ポリシーの節）
  for (const [group, tab] of [['Members', 'members'], ['Hosts', 'hosts'], ['Policy', 'policy'], ['Admin', 'policy']]) {
    plusSections.mockClear();
    await open('#plusWorkspace' + group, 'settings.workspace.openInPlus');
    expect(plusSections.mock.calls).toEqual([['organization', 'organization', 'ws-o', tab]]);
  }

  // 個人のワークスペース: メンバー・共有ポリシー・管理（組織の設定へ移る行だけのもの）を隠し、使用量とストレージは残る
  update({
    route: { area: 'settings', path: ['workspace'] },
    plus: { ...signedIn, settings: { organizationName: '', personalBilling: true, organizationBilling: false, storageEnabled: true } },
    plusSections,
    workspaces: ws('personal'),
  });
  // 個人のワークスペースでは、まとまりの見出しは「個人」
  expect(workspaceHeading()).toBe('settings.remote.workspaces.personal');
  expect([...wsPage.querySelectorAll<HTMLElement>('[data-workspace-group]')].map(el => el.dataset.workspaceGroup))
    .toEqual(['overview', 'hosts', 'usage', 'storage']);
  expect(wsPage.querySelector('#plusWorkspaceMembers')).toBeNull();
  expect(wsPage.querySelector('#plusWorkspaceAdmin')).toBeNull();
  await open('#workspacePanel', 'app.frame.consumption');
  expect(plusSections).toHaveBeenLastCalledWith('billing', 'personal', 'ws-p');
  // ストレージが無効ならストレージのグループを出さない
  update({
    route: { area: 'settings', path: ['workspace'] },
    plus: { ...signedIn, settings: { organizationName: '', personalBilling: false, organizationBilling: false, storageEnabled: false } },
    plusSections,
    workspaces: ws('personal'),
  });
  expect(wsPage.querySelector('#plusWorkspaceStorage')).toBeNull();
});

test('the desktop Plus pages separate account (without usage or storage) from workspace', async () => {
  const status = { signedIn: true, account: { email: 'person@example.invalid', status: 'free' }, host: { state: 'ok' } };
  const request = vi.fn(async (command: string) => command === 'plusStatus' ? status : null);
  const source = createPlusSettings({ request });
  const plus = { ...signedIn, email: 'person@example.invalid', operator: true,
    // 組織の名前が無い（開いているワークスペースが個人）ので、ワークスペースのページには個人のプランが出る
    settings: { organizationName: '', personalBilling: true, organizationBilling: true, storageEnabled: true } };
  const { props, update } = renderFrame({
    route: { area: 'settings', path: ['profile'] }, plus,
    desktopSettings: { plus: { source, openExternal: vi.fn() } },
  });
  expect(await screen.findByText('person@example.invalid', {}, { timeout: 5000 })).toBeDefined();
  const page = props.outlets.settingsBody.querySelector('#profilePanel') as HTMLElement;
  expect([...page.querySelectorAll('#plusAccount, #plusOperator, #plusThisPc')].map(section => section.id))
    .toEqual(['plusAccount', 'plusThisPc', 'plusOperator']);
  // アカウントには請求・ストレージ・組織の行を出さない
  expect([...page.querySelectorAll('[data-plus-entry]')].map(row => (row as HTMLElement).dataset.plusEntry))
    .toEqual(['remote', 'operator']);
  const logout = within(page).getByRole('button', { name: 'settings.plus.signOut' });
  fireEvent.click(within(page).getByRole('button', { name: 'settings.nav.remote' }));
  expect(props.onNavigate).toHaveBeenLastCalledWith({ area: 'settings', path: ['remote'] });
  fireEvent.click(within(page).getByRole('button', { name: 'app.frame.operator' }));
  expect(props.onExternal).toHaveBeenLastCalledWith('https://account.pleiad.dev/admin/tenant-billing');
  fireEvent.click(logout);
  expect(request).toHaveBeenCalledWith('plusLogout');

  // ワークスペースのページにプラン・使用量・ストレージ・組織が入る
  update({ route: { area: 'settings', path: ['workspace'] }, plus, desktopSettings: { plus: { source, openExternal: vi.fn() } } });
  const wsPage = await waitFor(() => {
    const node = props.outlets.settingsBody.querySelector('#workspacePanel');
    if (!node || !node.textContent?.includes('settings.plus.free')) throw new Error('workspace not mounted');
    return node as HTMLElement;
  }, { timeout: 5000 });
  expect(wsPage.querySelector('[data-plus-entry="storage"]')).not.toBeNull();
});

test('the desktop account row names the person without the email, and changes or resets the name only when Plus can', async () => {
  const account = { email: 'person@example.invalid', status: 'free', displayNameEditable: true };
  let status: Record<string, unknown> = { signedIn: true, account, host: { state: 'ok' } };
  const saved: unknown[] = [];
  const request = vi.fn(async (command: string, args?: { displayName: string | null }) => {
    if (command === 'plusStatus') return status;
    if (command === 'plusProfileSet') { saved.push(args?.displayName); return { displayName: args?.displayName ?? 'Hanako Example' }; }
    return null;
  });
  const source = createPlusSettings({ request });
  const { props } = renderFrame({
    route: { area: 'settings', path: ['profile'] }, plus: { ...signedIn, email: 'person@example.invalid' },
    desktopSettings: { plus: { source, openExternal: vi.fn() } },
  });
  const row = await waitFor(() => {
    const node = props.outlets.settingsBody.querySelector('#plusAccountRow') as HTMLElement | null;
    if (!node) throw new Error('account row not mounted');
    return node;
  }, { timeout: 5000 });
  // 名前の無い人: 名前はメールの @ より前。メールは下の行に識別として出すだけで、名前の欄には出さない
  expect(row.querySelector('.rm-nm')?.textContent).toBe('person');
  expect(row.querySelector('.rm-sub')?.textContent).toBe('person@example.invalid');

  fireEvent.click(within(row).getByRole('button', { name: 'app.frame.name.change' }));
  let dialog = await screen.findByRole('dialog', { name: 'app.frame.name.title' });
  const field = () => within(screen.getByRole('dialog', { name: 'app.frame.name.title' })).getByRole('textbox', { name: 'app.frame.name.label' }) as HTMLInputElement;
  expect(field().value).toBe('');
  // 41 文字は保存できず、理由を出す（Plus へ送らない）
  fireEvent.change(field(), { target: { value: 'a'.repeat(41) } });
  expect(within(dialog).getByText('app.frame.name.errors.tooLong')).toBeDefined();
  expect((within(dialog).getByRole('button', { name: 'app.frame.name.save' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(field(), { target: { value: '  Taro Example ' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'app.frame.name.save' }));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'app.frame.name.title' })).toBeNull());
  expect(saved).toEqual(['Taro Example']);
  // 状態の出来事を待たずに、返った名前で行を変える
  await waitFor(() => expect(row.querySelector('.rm-nm')?.textContent).toBe('Taro Example'));

  // 空にして保存すると初期値（Plus が返した Google のアカウント名）に戻る
  fireEvent.click(within(row).getByRole('button', { name: 'app.frame.name.change' }));
  dialog = await screen.findByRole('dialog', { name: 'app.frame.name.title' });
  expect(field().value).toBe('Taro Example');
  fireEvent.change(field(), { target: { value: '   ' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'app.frame.name.save' }));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'app.frame.name.title' })).toBeNull());
  expect(saved).toEqual(['Taro Example', null]);
  await waitFor(() => expect(row.querySelector('.rm-nm')?.textContent).toBe('Hanako Example'));

  // 名前を変える口の無い Plus（displayNameEditable が無い）には、ボタンを出さない
  status = { signedIn: true, account: { email: 'person@example.invalid', status: 'free' }, host: { state: 'ok' } };
  await act(async () => { await source.refresh?.(); });
  await waitFor(() => expect(within(row).queryByRole('button', { name: 'app.frame.name.change' })).toBeNull());
  expect(row.querySelector('.rm-nm')?.textContent).not.toContain('@');
});

test('the account menu is one avatar under the settings gear and carries login, settings and logout', async () => {
  // ログイン・ログアウトは、デスクトップ版が store に登録する（設定の Pleiad Plus のボタンと同じ操作）
  const accountActions = { signIn: vi.fn(), signOut: vi.fn() };
  const { props, update } = renderFrame({ plus: { available: true, connected: false, email: '', operator: false }, accountActions });
  const rail = props.outlets.rail.querySelector('#sideRail')!;
  // ログインしていなければ人のアイコン。列の中の位置は、設定の歯車の次（いちばん下）
  const person = within(rail as HTMLElement).getByRole('button', { name: 'app.frame.account' });
  expect(person.id).toBe('sideAvatar');
  expect(person.querySelector('.side-av')).toBeNull();
  expect(rail.querySelectorAll('#sideAvatar')).toHaveLength(1);
  expect(rail.querySelector('#settings')!.compareDocumentPosition(person) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  fireEvent.click(person);
  const menu = await screen.findByRole('menu', { name: 'app.frame.account' });
  expect(within(menu).getAllByRole('menuitem').map(item => item.textContent)).toEqual(['settings.remote.groups.plusLogin', 'app.settings']);
  // どの行も、自分のアイコン（共通の Menu の icon に渡した svg）が付く。行ごとに別の絵
  const icons = (container: HTMLElement) => within(container).getAllByRole('menuitem').map(item => item.querySelector('svg.i')?.innerHTML);
  expect(icons(menu).every(Boolean)).toBe(true);
  expect(new Set(icons(menu)).size).toBe(2);
  fireEvent.click(within(menu).getByRole('menuitem', { name: 'settings.remote.groups.plusLogin' }));
  expect(accountActions.signIn).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('menu')).toBeNull();

  // ログインしていれば頭文字の丸。丸の名前はメールの @ より前（名前の無い古い Plus。メールアドレスそのものは名前にしない）。
  // 画像の口が無いメニューの見出しはアカウントの識別としてメール。設定・ログアウトが入る。運営者のときは運営者の画面が先頭
  update({ plus: { ...signedIn, operator: true } });
  const avatar = within(rail as HTMLElement).getByRole('button', { name: 'test' });
  expect(avatar.querySelector('.side-av')?.textContent).toBe('T');
  fireEvent.click(avatar);
  const open = await screen.findByRole('menu', { name: 'app.frame.account' });
  expect(open.querySelector('.head')?.textContent).toBe('test@example.invalid');
  expect(open.querySelector('.head svg')).toBeNull();
  expect(within(open).getAllByRole('menuitem').map(item => item.textContent)).toEqual(['app.frame.operator', 'app.settings', 'settings.plus.signOut']);
  expect(icons(open).every(Boolean)).toBe(true);
  expect(new Set(icons(open)).size).toBe(3);
  fireEvent.click(within(open).getByRole('menuitem', { name: 'app.frame.operator' }));
  expect(props.onExternal).toHaveBeenLastCalledWith('https://account.pleiad.dev/admin/tenant-billing');
  fireEvent.click(avatar);
  fireEvent.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'app.settings' }));
  expect(props.onNavigate).toHaveBeenLastCalledWith({ area: 'settings', path: ['profile'] });
  fireEvent.click(avatar);
  fireEvent.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'settings.plus.signOut' }));
  expect(accountActions.signOut).toHaveBeenCalledTimes(1);
});

test('the account menu stays out of the way when Plus is unavailable or the page has no login of its own', () => {
  const { props, update } = renderFrame({ plus: { available: false, connected: false, email: '', operator: false } });
  expect(props.outlets.rail.querySelector('#sideAvatar')).toBeNull();
  // ログイン・ログアウトの操作が登録されていなければ、ログイン後は「設定」だけ
  update({ plus: signedIn });
  fireEvent.click(within(props.outlets.rail).getByRole('button', { name: 'test' }));
  expect(within(screen.getByRole('menu')).getAllByRole('menuitem').map(item => item.textContent)).toEqual(['app.settings']);
  // 未ログインでログインの入口も無ければ、入れるものが無いので出さない
  update({ plus: { available: true, connected: false, email: '', operator: false } });
  expect(props.outlets.rail.querySelector('#sideAvatar')).toBeNull();
});

test('the browser form registers only a logout, so the signed-in menu has settings and logout and no login', async () => {
  const signOut = vi.fn();
  const { props, update } = renderFrame({ plus: signedIn, accountActions: { signOut } });
  fireEvent.click(within(props.outlets.rail).getByRole('button', { name: 'test' }));
  const menu = await screen.findByRole('menu');
  expect(within(menu).getAllByRole('menuitem').map(item => item.textContent)).toEqual(['app.settings', 'settings.plus.signOut']);
  fireEvent.click(within(menu).getByRole('menuitem', { name: 'settings.plus.signOut' }));
  expect(signOut).toHaveBeenCalledTimes(1);
  // ログインの操作は無いので、ログインしていなければ入口ごと出さない
  update({ plus: { available: true, connected: false, email: '', operator: false } });
  expect(props.outlets.rail.querySelector('#sideAvatar')).toBeNull();
});

test('in mobile shell, AccountMenu renders phone login/logout, plan, account sheet and notifications from plyRemote', async () => {
  const login = vi.fn(async () => ({ ok: true }));
  const logout = vi.fn(async () => ({ ok: true }));
  const openAccount = vi.fn(async () => ({ ok: true }));
  const billingAction = vi.fn(async () => ({ result: 'restored' }));
  const notifyUpdate = vi.fn(async () => ({ enabled: true, permission: 'granted', settings: { enabled: true, reply: false } }));
  let pushState: ((s: any) => void) | undefined;
  let current: any = { plus: 'on', login: 'out', status: null };
  (window as any).plyRemote = {
    hostId: 'hostzzzzzzzzzzzzzzzgvkomka',
    shell: 'mobile',
    account: {
      state: async () => current,
      onState: (fn: (s: any) => void) => { pushState = fn; return () => { pushState = undefined; }; },
      login, logout, openAccount, billingAction, openBilling: async () => ({ ok: true }),
    },
    notify: {
      state: async () => ({ enabled: true, permission: 'granted', settings: { enabled: true, reply: true } }),
      enable: async () => ({ ok: true }),
      update: notifyUpdate,
    },
    openPair: async () => {},
  };
  try {
    const { props } = renderFrame({ plus: { available: false, connected: false, email: '', operator: false } });
    const rail = props.outlets.rail.querySelector('#sideRail')!;
    const person = within(rail as HTMLElement).getByRole('button', { name: 'app.frame.account' });
    fireEvent.click(person);
    const outMenu = await screen.findByRole('menu', { name: 'app.frame.account' });
    expect(within(outMenu).getAllByRole('menuitem').map(i => i.textContent)).toEqual([
      'settings.remote.groups.plusLogin',
      'notify.mobile.title',
      'app.settings',
    ]);
    fireEvent.click(within(outMenu).getByRole('menuitem', { name: 'settings.remote.groups.plusLogin' }));
    expect(login).toHaveBeenCalledTimes(1);

    current = {
      plus: 'on', login: 'in', uid: 'u1', email: 'phone@example.invalid',
      status: 'plus', billing: { state: 'none', canPurchase: { store: true } }, storeConfigured: true,
    };
    pushState?.(current);
    const avatar = await within(rail as HTMLElement).findByRole('button', { name: 'phone' });
    fireEvent.click(avatar);
    const inMenu = await screen.findByRole('menu', { name: 'app.frame.account' });
    expect(within(inMenu).getAllByRole('menuitem').map(i => i.textContent)).toEqual([
      'Pleiad Plus',
      'settings.plus.manage',
      'notify.mobile.title',
      'app.settings',
      'settings.plus.signOut',
    ]);
    fireEvent.click(within(inMenu).getByRole('menuitem', { name: 'Pleiad Plus' }));
    await screen.findByRole('dialog', { name: 'Pleiad Plus' });
    fireEvent.click(screen.getByRole('button', { name: 'settings.plus.billing.restore' }));
    expect(billingAction).toHaveBeenCalledWith('restore');
  } finally {
    delete (window as any).plyRemote;
  }
});

// 左の列に出ているまとまり（data-settings-group）と、その中の行の id
const shownGroups = (menu: HTMLElement) => [...menu.querySelectorAll<HTMLElement>('.settings-group:not([hidden])')].map(group => group.dataset.settingsGroup);
const groupRows = (menu: HTMLElement, group: string) =>
  [...menu.querySelectorAll<HTMLButtonElement>(`[data-settings-group="${group}"]:not([hidden]) .settings-link`)].filter(row => !row.hidden).map(row => row.id);
const searchFor = (menu: HTMLElement, value: string) => fireEvent.change(within(menu).getByRole('searchbox'), { target: { value } });
/** 検索の結果（名前と、それがある場所） */
const hits = (menu: HTMLElement) => [...menu.querySelectorAll('.settings-hit')]
  .map(row => [row.querySelector('span')?.textContent, row.querySelector('small')?.textContent]);

test('settings list one row per page under plain headings, one profile row for the account and no leftover Plus rows', () => {
  const settings = [
    { id: 'general', label: 'General', group: 'application' },
    // Plus 側が古いまとまりの名前（organization）で登録した項目は、ワークスペースのまとまりに並ぶ
    { id: 'integrations', label: 'app.frame.connections', group: 'organization' },
    { id: 'plan-admin', label: 'Plan admin', group: 'account', requiresPlus: true },
  ] as const;
  const plus = { ...signedIn, operator: true,
    settings: { organizationName: 'Production team', personalBilling: true, organizationBilling: true, storageEnabled: true } };
  const route = { area: 'settings', path: ['connections'] };
  const { props, update } = renderFrame({ route, settings, plus });
  const menu = screen.getByRole('navigation', { name: 'app.settings' });
  // まとまりは見出しだけで、開閉はしない（運営者の項目が無いので、運営者は出さない）
  expect(shownGroups(menu)).toEqual(['app', 'agents', 'account', 'workspace']);
  expect(within(menu).getAllByRole('heading', { level: 2 }).slice(0, 3).map(heading => heading.textContent))
    .toEqual(['settings.group.app', 'settings.group.agents', 'settings.group.account']);
  expect(menu.querySelector('[aria-expanded]')).toBeNull();
  expect(groupRows(menu, 'app')).toEqual(['generalTab', 'notifyTab', 'voiceTab', 'aboutTab']);
  // 操作の権限・連携は、中身が登録されているときだけ
  expect(groupRows(menu, 'agents')).toEqual(['connectionsTab', 'chatTab', 'delegationTab', 'pluginsTab', 'secretsTab']);
  // Plus が登録した項目は、そのまとまりの後ろに並ぶ
  expect(groupRows(menu, 'account')).toEqual(['profileTab', 'remoteTab', 'dataTab', 'frame-setting-plan-admin']);
  expect(groupRows(menu, 'workspace')).toEqual(['workspaceTab', 'frame-setting-integrations']);
  // 行には印（線の絵）が付く
  const connections = menu.querySelector('#connectionsTab')!;
  expect(connections.querySelector('svg')?.getAttribute('class')).toBe('i');
  expect(connections.querySelector('svg [fill]')).toBeNull();
  // 旧設定の「アカウント」「プロフィール」「請求」「組織」「運営者」の入口は、左の行としては無い
  for (const name of ['app.frame.account', 'app.frame.profile', 'app.frame.consumption', 'app.frame.storage', 'app.frame.organization', 'app.frame.operator', 'app.frame.management']) {
    expect(within(menu).queryByRole('button', { name })).toBeNull();
  }
  fireEvent.click(within(menu).getByRole('button', { name: 'settings.nav.profile' }));
  expect(props.onNavigate).toHaveBeenLastCalledWith({ area: 'settings', path: ['profile'] });
  fireEvent.click(within(menu).getByRole('button', { name: 'app.frame.connections' }));
  expect(props.onNavigate).toHaveBeenLastCalledWith({ area: 'settings', path: ['integrations'] });
  expect(within(menu).getByRole('button', { current: 'page' }).id).toBe('connectionsTab');
  // 登録した項目（settingsPages に無いもの）を除くと、行の並びは settingsPages のとおり
  expect([...menu.querySelectorAll('.settings-link')].map(button => button.id).filter(id => !id.startsWith('frame-setting-')))
    .toEqual(settingsPages.map(([, button]) => button));

  // ログインしていなければ、Plus の行も Plus が登録した項目も出さない（ほかの行は変わらない）
  update({ route, settings, plus: { available: true, connected: false, email: '', operator: false } });
  expect(groupRows(menu, 'account')).toEqual(['remoteTab', 'dataTab']);
  expect(groupRows(menu, 'agents')).toContain('delegationTab');
  expect(groupRows(menu, 'workspace')).toEqual(['frame-setting-integrations']);
});

test('the settings list moves by the arrow keys, and the search finds pages, tabs, fields and former names', async () => {
  const words: Record<string, string> = { 'settings.searchWords.usage': 'former-usage', 'settings.searchWords.compaction': 'former-compaction' };
  const { props, update } = renderFrame({ narrow: false, translate: key => words[key] ?? key });
  const menu = screen.getByRole('navigation', { name: 'app.settings' });
  const box = within(menu).getByRole('searchbox');
  const row = (id: string) => menu.querySelector<HTMLElement>(`#${id}`)!;
  // 設定を開くと、焦点は開いたページの行へ。上下の矢印で行を移り、いちばん上の行の上は検索の欄。Home・End は端の行
  update({ route: { area: 'settings', path: ['notify'] } });
  expect(document.activeElement).toBe(row('notifyTab'));
  fireEvent.keyDown(row('notifyTab'), { key: 'ArrowUp' });
  expect(document.activeElement).toBe(row('generalTab'));
  fireEvent.keyDown(row('generalTab'), { key: 'ArrowUp' });
  expect(document.activeElement).toBe(box);
  fireEvent.keyDown(box, { key: 'ArrowDown' });
  expect(document.activeElement).toBe(row('generalTab'));
  fireEvent.keyDown(row('generalTab'), { key: 'End' });
  expect(document.activeElement).toBe(row('dataTab'));
  expect(props.onNavigate).not.toHaveBeenCalled();

  // タブの名前。前の名前（言い換え）でも同じ場所に当たる
  searchFor(menu, 'settings.tab.usage');
  expect(hits(menu)).toEqual([['settings.tab.usage', 'settings.nav.connections']]);
  expect(menu.querySelector('.settings-pages')).toBeNull();
  searchFor(menu, 'former-usage');
  expect(hits(menu)).toEqual([['settings.tab.usage', 'settings.nav.connections']]);
  fireEvent.click(menu.querySelector('.settings-hit')!);
  expect(props.onNavigate).toHaveBeenLastCalledWith({ area: 'settings', path: ['connections', 'usage'] });
  // 欄の名前は「ページ › 欄」の形で当たり、押すとそのページを開く。当たった字は強める
  searchFor(menu, 'COMPACTION.autoEnabled');
  expect(hits(menu)).toEqual([['compaction.autoEnabled', 'settings.nav.chat']]);
  expect(menu.querySelector('mark')?.textContent).toBe('compaction.autoEnabled');
  searchFor(menu, 'former-compaction');
  expect(hits(menu)).toEqual([['compaction.autoEnabled', 'settings.nav.chat']]);
  // Enter は先頭の結果を開く。Esc は検索をやめるだけ
  fireEvent.keyDown(box, { key: 'Enter' });
  expect(props.onNavigate).toHaveBeenLastCalledWith({ area: 'settings', path: ['chat'] });
  fireEvent.keyDown(box, { key: 'Escape' });
  expect((box as HTMLInputElement).value).toBe('');
  expect(row('generalTab')).not.toBeNull();
  // 無いときはその旨を出す。消すボタンで一覧へ戻り、焦点は欄に残る
  searchFor(menu, 'nothing-like-this');
  expect(within(menu).getByRole('status').textContent).toBe('settings.search.none');
  fireEvent.click(within(menu).getByRole('button', { name: 'settings.search.clear' }));
  expect(menu.querySelector('.settings-pages')).not.toBeNull();
  expect(document.activeElement).toBe(box);
});

test('a field chosen in the search is scrolled to on its page, and is waited for while the page loads', async () => {
  let finish!: (component: () => React.JSX.Element) => void;
  const loadBody = vi.fn(() => new Promise<() => React.JSX.Element>(resolve => { finish = resolve; }));
  const settings: SettingsEntry[] = [{ id: 'general', label: 'settings.nav.general', group: 'application', loadBody }];
  const { update } = renderFrame({ route: { area: 'settings', path: ['chat'] }, settings });
  const menu = screen.getByRole('navigation', { name: 'app.settings' });
  searchFor(menu, 'settings.input.historyRecall.title');
  fireEvent.click(menu.querySelector('.settings-hit')!);
  update({ route: { area: 'settings', path: ['general'] }, settings });
  const scrolled = vi.fn();
  await act(async () => finish(() => <div data-setting-label="settings.input.historyRecall.title" ref={node => { if (node) node.scrollIntoView = scrolled; }}>Theme</div>));
  await waitFor(() => expect(scrolled).toHaveBeenCalledOnce());
});

// 帯で選んだ範囲を本文から読み書きする（useSettingScope）
function ScopeProbe({ name }: { name: string }) {
  const scope = useSettingScope();
  return <button type="button" onClick={() => { void scope?.set(`${name}.value`, 1); }}>{`${name}:${scope?.scope}:${scope?.folder ?? ''}`}</button>;
}

test('a page with scopes has one switch beside its title, and its body reads and writes in the chosen scope', async () => {
  const invoke = vi.fn(async (op: string, _args?: Record<string, unknown>) =>
    op === 'settings.get' ? { value: { 'D:/work/saved': { a: 1, b: 2 } } } : { ok: true });
  const probe = (name: string) => () => <ScopeProbe name={name} />;
  const settings: SettingsEntry[] = [
    { id: 'chat', label: 'Chat', group: 'application', scopes: ['account', 'host', 'folder'], Body: probe('chat') },
    { id: 'secrets', label: 'Secrets', group: 'application', scopes: ['account', 'host'], Body: probe('secrets') },
    { id: 'notify', label: 'Notify', group: 'application', Body: () => <p>notify body</p> },
  ];
  const { props, update } = renderFrame({ route: { area: 'settings', path: ['chat'] }, settings,
    desktopSettings: { scope: { invoke, hosts: {
      own: () => 'one', list: () => [{ id: 'one', name: 'PC', status: 'ready' }], open: vi.fn(), target: vi.fn(),
      jobs: () => [], counts: () => ({ byHost: {} }), subscribe: () => () => {},
    }, recentFolders: () => [{ value: 'D:/work/recent', hint: 'today' }] } } });
  expect(document.querySelector('.settings-host, .settings-host-menu, .settings-host-state')).toBeNull();
  // 本文は開いたページだけ。範囲の切り替えは名前の右に 1 つ
  expect([...document.querySelectorAll<HTMLElement>('.settings-page-body')].map(body => body.dataset.page)).toEqual(['chat']);
  expect(screen.getByRole('heading', { level: 3 }).textContent).toBe('Chat');
  expect(document.querySelectorAll('.settings-scope-bar')).toHaveLength(1);
  const scopeButtons = () => [...document.querySelectorAll<HTMLButtonElement>('.settings-page-title > .settings-scope-bar .scope-header-bar-seg button')];
  // 最初はこの PC。本文は選んだ範囲で書く
  expect(scopeButtons().map(button => button.getAttribute('aria-pressed'))).toEqual(['false', 'true', 'false']);
  fireEvent.click(screen.getByRole('button', { name: 'chat:host:' }));
  expect(invoke).toHaveBeenLastCalledWith('settings.set', { key: 'chat.value', value: 1, scope: 'host' });
  fireEvent.click(scopeButtons()[0]);
  fireEvent.click(screen.getByRole('button', { name: 'chat:account:' }));
  expect(invoke).toHaveBeenLastCalledWith('settings.set', { key: 'chat.value', value: 1, scope: 'account' });
  // フォルダーの一覧は、最近の会話の場所と、フォルダーの層に値があるフォルダー（settings.get の repoDefaults）
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('settings.get', { key: 'repoDefaults' }));
  fireEvent.click(scopeButtons()[2]);
  fireEvent.click(await screen.findByRole('button', { name: 'chat:folder:D:/work/recent' }));
  expect(invoke).toHaveBeenLastCalledWith('settings.set', { key: 'chat.value', value: 1, scope: 'folder', folder: 'D:/work/recent' });
  // 範囲を持たないページに切り替えは出ない。フォルダーの無いページは「この PC」から始まり、戻れば選んだフォルダーのまま
  const go = (id: string) => update({ route: { area: 'settings', path: [id] }, settings, desktopSettings: props.desktopSettings });
  go('notify');
  expect(screen.getByText('notify body')).toBeDefined();
  expect(document.querySelector('.settings-scope-bar')).toBeNull();
  go('secrets');
  expect(screen.getByRole('button', { name: 'secrets:host:' })).toBeDefined();
  expect(scopeButtons()).toHaveLength(2);
  go('chat');
  expect(screen.getByRole('button', { name: 'chat:folder:D:/work/recent' })).toBeDefined();
});

test('choosing the account on the plugin page does not carry over to delegation, which has no account and starts at this PC', async () => {
  const invoke = vi.fn(async (op: string) => (op === 'settings.get' ? { value: {} } : { ok: true }));
  const probe = (name: string) => () => <ScopeProbe name={name} />;
  // 実際のページと同じ選択肢: プラグインは 3 つ、委譲はこの PC とフォルダーだけ
  const settings: SettingsEntry[] = [
    { id: 'plugins', label: 'Plugins', group: 'application', scopes: ['account', 'host', 'folder'], Body: probe('plugins') },
    { id: 'delegation', label: 'Delegation', group: 'application', scopes: ['host', 'folder'], Body: probe('delegation') },
  ];
  const { update } = renderFrame({ route: { area: 'settings', path: ['plugins'] }, settings,
    desktopSettings: { scope: { invoke, recentFolders: () => [] } } });
  const seg = () => [...document.querySelectorAll<HTMLButtonElement>('.settings-scope-bar .scope-header-bar-seg button')];
  await waitFor(() => expect(seg()).toHaveLength(3));
  fireEvent.click(seg()[0]);
  expect(screen.getByRole('button', { name: 'plugins:account:' })).toBeDefined();
  // 委譲を開く。切り替えは 2 つ（この PC・フォルダー）で、この PC が選ばれている
  update({ route: { area: 'settings', path: ['delegation'] } });
  await waitFor(() => expect(screen.getByRole('button', { name: 'delegation:host:' })).toBeDefined());
  expect(seg()).toHaveLength(2);
  expect(seg().map(button => button.getAttribute('aria-pressed'))).toEqual(['true', 'false']);
  expect(screen.queryByRole('button', { name: /^delegation:account/ })).toBeNull();
  // プラグインのページへ戻っても、アカウントの選択はそのまま
  update({ route: { area: 'settings', path: ['plugins'] } });
  await waitFor(() => expect(screen.getByRole('button', { name: 'plugins:account:' })).toBeDefined());
});

test('a tab with nothing in the chosen scope is left out, and the first tab shows instead', async () => {
  const invoke = vi.fn(async () => ({ value: {} }));
  // クラウドの委譲と同じ形: 「詳細」は、フォルダーの範囲では中身が無い
  const settings: SettingsEntry[] = [{
    id: 'delegation', label: 'Delegation', group: 'application', scopes: ['host', 'folder'],
    tabVisible: (tab, scope) => tab !== 'detail' || scope !== 'folder',
    Body: ({ tab }: FrameSectionProps) => <p>{`shown:${tab}`}</p>,
  }];
  renderFrame({ route: { area: 'settings', path: ['delegation', 'detail'] }, settings,
    desktopSettings: { scope: { invoke, recentFolders: () => [{ value: 'D:/work/recent', hint: 'today' }] } } });
  const seg = () => [...document.querySelectorAll<HTMLButtonElement>('.settings-scope-bar .scope-header-bar-seg button')];
  await waitFor(() => expect(seg()).toHaveLength(2));
  const tabs = () => screen.getAllByRole('tab').length;
  expect(screen.getByText('shown:detail')).toBeDefined();
  const all = tabs();
  fireEvent.click(seg()[1]);
  await waitFor(() => expect(screen.getByText('shown:candidates')).toBeDefined());
  expect(tabs()).toBe(all - 1);
  // この PC に戻すと、開いていたタブに戻る
  fireEvent.click(seg()[0]);
  await waitFor(() => expect(screen.getByText('shown:detail')).toBeDefined());
  expect(tabs()).toBe(all);
});

// Plus が配る画面（ブラウザー版）の設定の契約（web/plus-settings-contract.mjs）の項目。本文は Plus のモジュール（mount）が描くので、ここでは偽の mount を渡す
function contractSettings(overrides: Partial<PlusSettingsHandlers> = {}, operator = true, storage = true) {
  const handlers: PlusSettingsHandlers = {
    session: { id: 'account-1' }, tenantId: 'tenant-1', theme: () => 'dark',
    close: vi.fn(), openExternal: vi.fn(), signOut: vi.fn(), changed: vi.fn(), ...overrides,
  };
  const disposed: string[] = [];
  const mount = vi.fn((id: string, root: HTMLElement, _context: PlusSettingsContext) => {
    root.textContent = `body:${id}`;
    return () => { disposed.push(id); };
  });
  const contract: PlusSettingsContract = {
    mount,
    entries: [
      { id: 'plus-account', group: 'plus', label: 'Account' },
      { id: 'plus-billing', group: 'plus', label: 'Billing' },
      // ストレージは Plus が storageEnabled のときだけ項目を返す（使用量の次、組織の前。個人のワークスペースのもの）
      ...(storage ? [{ id: 'plus-storage', group: 'plus', label: 'Storage', tenantId: 'tenant-personal' }] as const : []),
      { id: 'plus-organization', group: 'plus', label: 'Organization', sub: 'Production team', tenantId: 'tenant-org' },
      ...(operator ? [
        { id: 'operator-accounts', group: 'operator', label: 'Accounts' },
        { id: 'operator-audit', group: 'operator', label: 'Audit log' },
      ] as const : []),
    ],
  };
  const settings: SettingsEntry[] = [
    { id: 'general', label: 'General', group: 'application' },
    ...plusSettingsEntries(contract, handlers, key => key),
  ];
  return { handlers, disposed, mount, settings };
}

test('settings with a legacy Plus contract sort account vs workspace items, show the operator group, and drop the fixed Plus rows and page', () => {
  const { settings } = contractSettings();
  const route = { area: 'settings' as const, path: ['plus-account'] };
  const { props, update } = renderFrame({ route, settings, plus: { ...signedIn, operator: true } });
  const menu = screen.getByRole('navigation', { name: 'app.settings' });
  // 古い形の契約（category なし）でも、アカウントはアカウント、使用量・ストレージ・組織はワークスペース、運営者は運営者に振り分ける
  expect(shownGroups(menu)).toEqual(['app', 'agents', 'account', 'workspace', 'operator']);
  // 固定の「プロフィール」「ワークスペース」の行は隠れ、Plus の項目が代わりに並ぶ（Pleiad のページは後ろに残る）
  expect(groupRows(menu, 'account')).toEqual(['remoteTab', 'dataTab', 'frame-setting-plus-account']);
  expect(groupRows(menu, 'workspace')).toEqual(['frame-setting-plus-billing', 'frame-setting-plus-storage', 'frame-setting-plus-organization']);
  expect(groupRows(menu, 'operator')).toEqual(['frame-setting-operator-accounts', 'frame-setting-operator-audit']);
  expect((menu.querySelector('#profileTab') as HTMLElement).hidden).toBe(true);
  // 本文は枠の 1 か所（#frameSettingBody）で、契約が無いときのプロフィールのページは出ない
  expect(props.outlets.settingsBody.querySelector('#profilePanel')).toBeNull();
  // 補足は行の中に出る。押すと、その項目へ移る
  const organization = within(menu).getByRole('button', { name: /Organization/ });
  expect(organization.textContent).toContain('Production team');
  fireEvent.click(organization);
  expect(props.onNavigate).toHaveBeenLastCalledWith({ area: 'settings', path: ['plus-organization'] });
  fireEvent.click(within(menu).getByRole('button', { name: 'Audit log' }));
  expect(props.onNavigate).toHaveBeenLastCalledWith({ area: 'settings', path: ['operator-audit'] });
  expect(within(menu).getByRole('button', { name: 'Account', current: 'page' }).id).toBe('frame-setting-plus-account');

  // 検索は名前と補足に当たる
  searchFor(menu, 'production');
  expect(hits(menu).map(([name]) => name)).toEqual(['Organization']);
  searchFor(menu, 'audit');
  expect(hits(menu)).toEqual([['Audit log', 'app.frame.operatorGroup']]);

  // ログインしていなければ、Plus の項目も運営者の項目も出さない
  searchFor(menu, '');
  update({ route, settings, plus: { available: true, connected: false, email: '', operator: false } });
  expect(shownGroups(menu)).toEqual(['app', 'agents', 'account']);
  expect(within(menu).queryByRole('button', { name: 'Audit log' })).toBeNull();
  expect(within(menu).queryByRole('button', { name: 'Billing' })).toBeNull();
});

test('a Plus contract that stacks its sections lists them as rows and scrolls inside Shadow DOM without remounting', async () => {
  const handlers: PlusSettingsHandlers = {
    session: { id: 'account-1' }, tenantId: 'tenant-org', theme: () => 'light',
    close: vi.fn(), openExternal: vi.fn(), signOut: vi.fn(), changed: vi.fn(),
  };
  const scrolled: string[] = [];
  const mount = vi.fn((id: string, root: HTMLElement, _context: PlusSettingsContext) => {
    const host = document.createElement('div');
    const shadow = host.attachShadow({ mode: 'open' });
    for (const sec of id === 'plus-account' ? ['profile', 'identity'] : ['overview', 'members', 'usage', 'storage']) {
      const section = document.createElement('section');
      section.dataset.section = sec;
      section.scrollIntoView = () => { scrolled.push(sec); };
      shadow.append(section);
    }
    root.append(host);
    return () => { host.remove(); };
  });
  const contract: PlusSettingsContract = {
    mount,
    entries: [
      {
        id: 'plus-account', group: 'plus', category: 'account', label: 'Account', sub: 'person@example.invalid',
        sections: [{ id: 'profile', label: 'Profile' }, { id: 'identity', label: 'Connections' }],
      },
      {
        id: 'plus-workspace', group: 'plus', category: 'workspace', label: 'Workspace', sub: 'Acme', tenantId: 'tenant-org',
        sections: [
          { id: 'overview', label: 'General' },
          { id: 'members', label: 'Members' },
          { id: 'usage', label: 'Usage' },
          { id: 'storage', label: 'Storage' },
        ],
      },
    ],
  };
  const settings: SettingsEntry[] = [
    { id: 'general', label: 'General', group: 'application' },
    ...plusSettingsEntries(contract, handlers, key => key),
  ];
  const { props, update } = renderFrame({ route: { area: 'settings', path: ['plus-workspace', 'overview'] }, settings, plus: signedIn });
  const menu = screen.getByRole('navigation', { name: 'app.settings' });
  expect(groupRows(menu, 'account')).toEqual(['remoteTab', 'dataTab', 'frame-setting-plus-account-profile', 'frame-setting-plus-account-identity']);
  expect(groupRows(menu, 'workspace')).toEqual([
    'frame-setting-plus-workspace-overview', 'frame-setting-plus-workspace-members',
    'frame-setting-plus-workspace-usage', 'frame-setting-plus-workspace-storage',
  ]);
  expect(within(menu).getByRole('button', { current: 'page' }).id).toBe('frame-setting-plus-workspace-overview');
  // 全部の節が並ぶ本文なので、見出しは節ではなく項目の名前。タブは出ない
  expect(screen.getByRole('heading', { level: 3 }).textContent).toBe('Workspace');
  expect(within(props.outlets.settingsBody).queryByRole('tab')).toBeNull();
  await waitFor(() => expect(mount).toHaveBeenCalledTimes(1));
  expect(mount.mock.calls[0][2].section).toBe('overview');

  // 同じワークスペースの中の別の節を押すと、path が [entry, section] になり、mount を作り直さず Shadow DOM の節へ送る
  fireEvent.click(within(menu).getByRole('button', { name: 'Usage' }));
  expect(props.onNavigate).toHaveBeenLastCalledWith({ area: 'settings', path: ['plus-workspace', 'usage'] });
  update({ route: { area: 'settings', path: ['plus-workspace', 'usage'] } });
  expect(mount).toHaveBeenCalledTimes(1);
  expect(scrolled).toEqual(['usage']);
  expect(within(menu).getByRole('button', { current: 'page' }).id).toBe('frame-setting-plus-workspace-usage');

  // 同じ行を押し直すと、送って離れた節へ戻る
  fireEvent.click(within(menu).getByRole('button', { name: 'Usage' }));
  expect(scrolled).toEqual(['usage', 'usage']);
  fireEvent.click(within(menu).getByRole('button', { name: 'Profile' }));
  expect(props.onNavigate).toHaveBeenLastCalledWith({ area: 'settings', path: ['plus-account', 'profile'] });
});

test('a stacked Plus body keeps the opened section in place while its contents arrive, until the person touches the screen', async () => {
  const grown = new Set<() => void>();
  vi.stubGlobal('ResizeObserver', class {
    constructor(private readonly changed: () => void) {}
    observe(node: Element) { if (node.classList.contains('plus-settings-entry')) grown.add(this.changed); }
    disconnect() { grown.delete(this.changed); }
  });
  const grow = () => { for (const changed of [...grown]) changed(); };
  const scrolled: string[] = [];
  const contract: PlusSettingsContract = {
    entries: [{ id: 'plus-workspace', group: 'plus', category: 'workspace', label: 'Workspace', sections: ['overview', 'members', 'usage'].map(id => ({ id, label: id })) }],
    mount: (_id, root) => {
      for (const id of ['overview', 'members', 'usage']) {
        const section = root.appendChild(document.createElement('section'));
        section.dataset.section = id;
        section.scrollIntoView = () => { scrolled.push(id); };
      }
    },
  };
  const settings = plusSettingsEntries(contract, { session: {}, theme: () => 'light', close: vi.fn(), openExternal: vi.fn(), signOut: vi.fn(), changed: vi.fn() }, key => key);
  const { props, update } = renderFrame({ route: { area: 'settings', path: ['plus-workspace', 'members'] }, settings, plus: signedIn });
  await waitFor(() => expect(props.outlets.settingsBody.querySelector('[data-section="members"]')).not.toBeNull());
  // 最初に送るのは Plus の本文。中身が届いて伸びた分だけ、枠が送り直す
  expect(scrolled).toEqual([]);
  grow();
  expect(scrolled).toEqual(['members']);
  // 人が触ったら、もう動かさない
  fireEvent.wheel(props.outlets.settingsBody);
  grow();
  expect(scrolled).toEqual(['members']);
  // 別の節を選んだら、その節へ送り、また伸びた分を直す。前の節へは戻らない
  update({ route: { area: 'settings', path: ['plus-workspace', 'usage'] } });
  grow();
  expect(scrolled).toEqual(['members', 'usage', 'usage']);
  // 先頭の節を開いたときと、離れた後は何もしない
  update({ route: { area: 'settings', path: ['general'] } });
  grow();
  expect(scrolled).toEqual(['members', 'usage', 'usage']);
});

test('the storage item is Plus\'s own item: Pleiad adds no storage row of its own with a contract, and none when Plus returns no item', async () => {
  const settings = { organizationName: 'Production team', personalBilling: true, organizationBilling: true, storageEnabled: true };
  const withItem = contractSettings();
  const first = renderFrame({ route: { area: 'settings', path: ['plus-storage'] }, settings: withItem.settings, plus: { ...signedIn, settings } });
  const menu = screen.getByRole('navigation', { name: 'app.settings' });
  // 左の列にある「Storage」は Plus の項目（plus-storage）ひとつだけ。Pleiad の固定の行（ページの中の行・左の行）は足さない
  expect(within(menu).getAllByRole('button', { name: /Storage/ }).map(button => button.id)).toEqual(['frame-setting-plus-storage']);
  expect(within(menu).queryByRole('button', { name: 'app.frame.storage' })).toBeNull();
  expect(first.props.outlets.settingsBody.querySelector('[data-plus-entry="storage"]')).toBeNull();
  // 開くと Plus の本文が、項目の tenantId（個人のワークスペース）で mount される
  await waitFor(() => expect(withItem.mount).toHaveBeenCalledTimes(1));
  expect(withItem.mount.mock.calls[0][0]).toBe('plus-storage');
  expect(withItem.mount.mock.calls[0][2].tenantId).toBe('tenant-personal');
  cleanup();

  // Plus が storageEnabled でないとき（項目を返さない）は、storageEnabled が true でも Pleiad は行を作らない
  const without = contractSettings({}, true, false);
  renderFrame({ route: { area: 'settings', path: ['plus-account'] }, settings: without.settings, plus: { ...signedIn, settings } });
  const menuWithout = screen.getByRole('navigation', { name: 'app.settings' });
  expect(within(menuWithout).queryByRole('button', { name: /Storage/ })).toBeNull();
  expect(within(menuWithout).queryByRole('button', { name: 'app.frame.storage' })).toBeNull();
});

test('the operator group is hidden when the contract returns no operator entries', () => {
  const { settings } = contractSettings({}, false);
  renderFrame({ route: { area: 'settings', path: ['plus-account'] }, settings, plus: signedIn });
  const menu = screen.getByRole('navigation', { name: 'app.settings' });
  expect(shownGroups(menu)).not.toContain('operator');
  expect(menu.querySelector('[id^="frame-setting-operator-"]')).toBeNull();
});

test('a contract entry mounts Plus\'s body with the context, switches between entries and releases it when leaving', async () => {
  const { handlers, disposed, mount, settings } = contractSettings();
  const plus = { ...signedIn, operator: true };
  const { props, update } = renderFrame({ route: { area: 'settings', path: ['plus-organization'] }, settings, plus });
  await waitFor(() => expect(mount).toHaveBeenCalledTimes(1));
  const [id, root, context] = mount.mock.calls[0];
  expect(id).toBe('plus-organization');
  expect(props.outlets.settingsBody.querySelector('#frameSettingBody')!.contains(root)).toBe(true);
  expect(root.textContent).toBe('body:plus-organization');
  // 項目が持つ tenantId を使う。session・theme・各操作はそのまま渡る
  expect(context).toMatchObject({ session: handlers.session, tenantId: 'tenant-org', theme: 'dark',
    close: handlers.close, openExternal: handlers.openExternal, signOut: handlers.signOut, changed: handlers.changed });
  expect(context.signal.aborted).toBe(false);
  expect(screen.getByRole('heading', { level: 3, name: 'Organization' })).toBeDefined();

  // 別の項目へ移ると、前の項目の signal が abort され、後始末が呼ばれる。tenantId を持たない項目は開いているワークスペース
  update({ route: { area: 'settings', path: ['plus-billing'] } });
  await waitFor(() => expect(mount).toHaveBeenCalledTimes(2));
  expect(context.signal.aborted).toBe(true);
  expect(disposed).toEqual(['plus-organization']);
  expect(mount.mock.calls[1][2].tenantId).toBe('tenant-1');
  expect(mount.mock.calls[1][2].signal.aborted).toBe(false);

  // 設定を離れると、その項目も後始末される
  update({ route: { area: 'chats', path: [] } });
  expect(mount.mock.calls[1][2].signal.aborted).toBe(true);
  expect(disposed).toEqual(['plus-organization', 'plus-billing']);
  expect(props.outlets.settingsBody.textContent).toBe('');
});

test('a contract entry that cannot mount shows the unavailable notice instead of an empty page', async () => {
  const { mount, settings } = contractSettings();
  mount.mockImplementation(() => { throw new Error('mount failed'); });
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  renderFrame({ route: { area: 'settings', path: ['plus-account'] }, settings, plus: signedIn });
  expect((await screen.findByRole('alert')).textContent).toBe('app.frame.plusSettingUnavailable');
  expect(error).toHaveBeenCalled();
  error.mockRestore();
});

test('a late cleanup from an async mount is called when the entry was left before it finished', async () => {
  const { mount, settings } = contractSettings();
  const cleanup = vi.fn();
  let finish!: (dispose: () => void) => void;
  mount.mockImplementationOnce(() => new Promise<() => void>(resolve => { finish = resolve; }) as never);
  const route = { area: 'settings' as const, path: ['plus-account'] };
  const { update } = renderFrame({ route, settings, plus: signedIn });
  await waitFor(() => expect(mount).toHaveBeenCalledTimes(1));
  update({ route: { area: 'chats', path: [] } });
  await act(async () => finish(cleanup));
  expect(cleanup).toHaveBeenCalledOnce();
});

test('the account menu opens the contract account and operator entries in the frame when the contract has them', async () => {
  const { settings } = contractSettings();
  const { props } = renderFrame({ settings, plus: { ...signedIn, operator: true } });
  const avatar = within(props.outlets.rail).getByRole('button', { name: 'test' });
  fireEvent.click(avatar);
  fireEvent.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'app.frame.operator' }));
  expect(props.onNavigate).toHaveBeenLastCalledWith({ area: 'settings', path: ['operator-accounts'] });
  expect(props.onExternal).not.toHaveBeenCalled();
  fireEvent.click(avatar);
  fireEvent.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'app.settings' }));
  expect(props.onNavigate).toHaveBeenLastCalledWith({ area: 'settings', path: ['plus-account'] });
});

test('the context\'s profileChanged hands a valid display name on trimmed, and drops everything else', async () => {
  const profileChanged = vi.fn();
  const { mount, settings } = contractSettings({ profileChanged });
  renderFrame({ route: { area: 'settings', path: ['plus-account'] }, settings, plus: signedIn });
  await waitFor(() => expect(mount).toHaveBeenCalledTimes(1));
  const { profileChanged: report } = mount.mock.calls[0][2];
  report({ displayName: '  花子  ' });
  expect(profileChanged).toHaveBeenLastCalledWith('花子');
  report({ displayName: 'a'.repeat(40) });
  expect(profileChanged).toHaveBeenLastCalledWith('a'.repeat(40));
  report({ displayName: '😀'.repeat(40) });
  expect(profileChanged).toHaveBeenLastCalledWith('😀'.repeat(40));
  expect(profileChanged).toHaveBeenCalledTimes(3);
  // 空・空白だけ・41 文字（絵文字も 1 文字）・文字列でない値・形の違う引数は、ハンドラーへ届かない
  const bad: unknown[] = [{ displayName: '' }, { displayName: '   ' }, { displayName: 'a'.repeat(41) }, { displayName: '😀'.repeat(41) },
    { displayName: 42 }, { displayName: null }, { displayName: ['a'] }, {}, null, undefined, 'hanako'];
  for (const value of bad) report(value as { displayName: string });
  expect(profileChanged).toHaveBeenCalledTimes(3);
});

test('a host that does not take profileChanged ignores the call instead of failing', async () => {
  const { mount, settings } = contractSettings();
  renderFrame({ route: { area: 'settings', path: ['plus-account'] }, settings, plus: signedIn });
  await waitFor(() => expect(mount).toHaveBeenCalledTimes(1));
  expect(() => mount.mock.calls[0][2].profileChanged({ displayName: '花子' })).not.toThrow();
  // 表示名が変わっても本文は作り直さない（保存した直後に入力が消えない）
  expect(mount).toHaveBeenCalledTimes(1);
});

test('the account circle and its name use the chosen display name, and the part of the email before @ when there is none', async () => {
  // ログインの操作があるとき、ログアウト後も丸（人のアイコン）は残る
  const { props, update } = renderFrame({ plus: signedIn, accountActions: { signIn: vi.fn(), signOut: vi.fn() } });
  const avatar = () => props.outlets.rail.querySelector('#sideAvatar') as HTMLElement;
  // 名前の無い（古い Plus の）応答: メールの @ より前（personName）。メールアドレスそのものは丸の名前に出さない
  expect(avatar().getAttribute('aria-label')).toBe('test');
  expect(avatar().getAttribute('title')).toBe('test');
  expect(avatar().textContent).toBe('T');
  update({ plus: { ...signedIn, displayName: 'hanako' } });
  expect(avatar().getAttribute('aria-label')).toBe('hanako');
  expect(avatar().getAttribute('title')).toBe('hanako');
  expect(avatar().textContent).toBe('H');
  update({ plus: { ...signedIn, displayName: '花子' } });
  expect(avatar().textContent).toBe('花');
  // メニューの見出しは、アカウントの識別としてメール（名前の欄ではない）
  fireEvent.click(avatar());
  expect(within(await screen.findByRole('menu')).getByText('test@example.invalid').className).toContain('head');
  // ログアウトしたら名前は出さない
  update({ plus: { available: true, connected: false, email: '', operator: false, displayName: '花子' } });
  expect(avatar().getAttribute('aria-label')).toBe('app.frame.account');
});

test('the account menu operator row still leaves for the operator page without an operator entry', async () => {
  const { settings } = contractSettings({}, false);
  const { props } = renderFrame({ settings, plus: { ...signedIn, operator: true } });
  fireEvent.click(within(props.outlets.rail).getByRole('button', { name: 'test' }));
  fireEvent.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'app.frame.operator' }));
  expect(props.onExternal).toHaveBeenLastCalledWith('https://account.pleiad.dev/admin/tenant-billing');
  expect(props.onNavigate).not.toHaveBeenCalled();
});

test('the current settings body survives frame updates and unmounts when leaving the page', async () => {
  const route = { area: 'settings' as const, path: ['connections'] };
  const loadBody = vi.fn(async () => () => <input aria-label="Connection name" />);
  const { props, update } = renderFrame({
    route, settings: [{ id: 'connections', group: 'application', label: 'Agents', loadBody }],
  });
  const input = await screen.findByRole('textbox', { name: 'Connection name' });
  fireEvent.change(input, { target: { value: 'Connection status from the settings controller' } });
  update({ listOpen: false, route });
  expect(screen.getByRole('textbox', { name: 'Connection name' })).toBe(input);
  expect((input as HTMLInputElement).value).toBe('Connection status from the settings controller');
  expect(loadBody).toHaveBeenCalledOnce();
  update({ listOpen: false, route: { area: 'settings', path: ['general'] } });
  expect(props.outlets.settingsBody.querySelector('#connectionsPanel')).toBeNull();
});

test('a registered desktop setting loads by route and ignores a result after leaving', async () => {
  let finish!: (component: () => React.JSX.Element) => void;
  const loadBody = vi.fn()
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockResolvedValue(() => <p>Current input settings</p>);
  const { props, update } = renderFrame({
    settings: [{ id: 'voice', label: 'Input', group: 'application', loadBody }],
  });
  expect(screen.getByRole('button', { name: 'Input' }).id).toBe('voiceTab');
  expect(loadBody).not.toHaveBeenCalled();
  expect(props.outlets.settingsBody.querySelector('#authSec')).toBeNull();
  const input = { area: 'settings', path: ['voice'] };
  update({ route: input });
  expect(loadBody).toHaveBeenCalledTimes(1);
  update({ route: { area: 'chats', path: [] } });
  await act(() => finish(() => <p>Stale input settings</p>));
  expect(screen.queryByText('Stale input settings')).toBeNull();
  update({ route: input });
  expect(await screen.findByText('Current input settings')).toBeDefined();
  // 見出しと本文（読み込みの古い結果は混ざらない）
  expect(screen.getByRole('heading', { level: 3 }).textContent).toBe('Input');
  expect(props.outlets.settingsBody.querySelector('#voicePanel')!.textContent).toBe('Current input settings');
});

test('a failed setting body can retry without leaving the route', async () => {
  const loadBody = vi.fn().mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(() => <p>Registered API key list</p>);
  renderFrame({
    route: { area: 'settings', path: ['secrets'] },
    settings: [{ id: 'secrets', label: 'API keys', group: 'application', loadBody }],
  });
  await screen.findByRole('alert');
  fireEvent.click(screen.getByRole('button', { name: 'pending.retry' }));
  expect(await screen.findByText('Registered API key list')).toBeDefined();
});

function settingsHost(navigate = vi.fn()) {
  const listeners = new Set<(frame: unknown, generation: number) => void>();
  const request = vi.fn();
  const accounts = {
    claude: { get: vi.fn(), invalidate: vi.fn() },
    accounts: { get: vi.fn(), invalidate: vi.fn() },
    endpoints: { get: vi.fn(), invalidate: vi.fn() },
  };
  const transport = {
    request,
    subscribe(listener: (frame: unknown, generation: number) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const connection = createSettingsConnection({ ownHostId: () => 'a'.repeat(26), hostConnections: { hostConnection: () => transport },
    transport: { ...transport, request(command, { hostId, ...args } = {}, options) {
      expect(hostId).toBe('a'.repeat(26));
      if (options) return request(command, args, options);
      return Object.keys(args).length ? request(command, args) : request(command);
    } }, accounts, navigate });
  return {
    connection, request, navigate, accounts, listeners, transport,
    receive(frame: object, generation = 2) {
      for (const listener of listeners) listener(frame, generation);
    },
    emit(event: object, generation = 2) {
      this.receive({ kind: 'event', event }, generation);
    },
  };
}

test('settings connection operations work without a mounted page and release their event subscription', async () => {
  const host = settingsHost();
  const event = vi.fn();
  const stop = host.connection.subscribe(event);
  host.connection.openSettings('connections/agents', ['codex']);
  expect(host.navigate).toHaveBeenCalledWith({ area: 'settings', path: ['connections', 'agents', 'codex'] });
  host.connection.openSettings('profile');
  expect(host.navigate).toHaveBeenCalledWith({ area: 'settings', path: ['profile'] });
  host.connection.openPreviewSettings();
  expect(host.navigate).toHaveBeenCalledWith({ area: 'settings', path: ['access', 'browser', 'confirmation'] });
  host.connection.listAgentAccounts('codex', { force: true });
  expect(host.accounts.accounts.get).toHaveBeenCalledWith('codex', { force: true });
  host.emit({ type: 'remotePairing', phase: 'request', request: { id: 'pair' } });
  expect(event).toHaveBeenCalledWith({ type: 'remotePairing', phase: 'request', request: { id: 'pair' } }, 2);
  host.emit({ type: 'auth', backend: 'codex' });
  expect(event).toHaveBeenLastCalledWith({ type: 'auth', backend: 'codex' }, 2);
  host.emit({ type: 'plusStatus' });
  expect(event).toHaveBeenLastCalledWith({ type: 'plusStatus' }, 2);
  await host.connection.operations.startPairing();
  await host.connection.operations.answerPairing('pair', true);
  await host.connection.operations.answerPairing('another', false);
  await host.connection.operations.cancelPairing();
  await host.connection.operations.revokeDevice('device');
  expect(host.request.mock.calls).toEqual([
    ['remotePairingStart'], ['remotePairingApprove', { id: 'pair' }], ['remotePairingDeny', { id: 'another' }],
    ['remotePairingCancel'], ['remoteRevoke', { id: 'device' }],
  ]);
  stop();
  host.emit({ type: 'auth' }, 3);
  expect(event).toHaveBeenCalledTimes(3);
  host.connection.dispose();
  expect(host.listeners.size).toBe(0);
});

test('startup reads verified endpoints and invalidates the account caches without a settings page', async () => {
  const host = settingsHost();
  const status = { agents: [{ id: 'codex' }], seen: true };
  const auth = new Map([['codex', { installed: true, loggedIn: false }]]);
  const capabilities = () => ({ compatEndpoints: true });
  host.request.mockResolvedValue(status);
  try {
    host.accounts.endpoints.get.mockResolvedValueOnce({ endpoints: [{ agent: 'codex', verifiedAt: 1 }] });
    expect(await host.connection.readOnboarding({ auth, capabilities, remote: false })).toEqual({ status, gate: null });
    host.emit({ type: 'compatEndpointsChanged' });
    expect(host.accounts.endpoints.invalidate).toHaveBeenCalledOnce();
    host.accounts.endpoints.get.mockResolvedValueOnce({ endpoints: [] });
    expect(await host.connection.readOnboarding({ auth, capabilities, remote: false })).toEqual({ status, gate: 'none' });
    host.accounts.endpoints.get.mockRejectedValueOnce(new Error('offline'));
    expect(await host.connection.readOnboarding({ auth, capabilities, remote: false })).toEqual({ status, gate: null });
    host.emit({ type: 'agentAccountsChanged', backend: 'codex' });
    expect(host.accounts.accounts.invalidate).toHaveBeenCalledWith('codex');
    host.receive({ kind: 'ready' }, 3);
    expect(host.accounts.claude.invalidate).toHaveBeenCalledOnce();
    expect(host.accounts.accounts.invalidate).toHaveBeenLastCalledWith();
    expect(host.accounts.endpoints.invalidate).toHaveBeenCalledTimes(2);
  } finally { host.connection.dispose(); }
});

test('input reads changes while closed, shows rejected writes, and keeps one settings body', async () => {
  const host = settingsHost();
  const input = createInputSettings(host.connection, { prefs: {}, backends: [] });
  try {
    const { props, update } = renderFrame({ desktopSettings: { input } });
    expect(props.outlets.settingsBody.querySelector('.settings-page-body')).toBeNull();
    act(() => host.emit({ type: 'prefs', prefs: { composerHistoryRecall: false } }));
    update({ route: { area: 'settings', path: ['general'] } });
    const control = await screen.findByRole('switch', { name: 'settings.input.historyRecall.title' });
    expect(control.getAttribute('aria-checked')).toBe('false');
    expect(screen.getAllByRole('switch')).toHaveLength(1);
    expect(props.outlets.settingsBody.querySelectorAll('#generalPanel')).toHaveLength(1);
    let reject!: (error: Error) => void;
    host.request.mockImplementationOnce(() => new Promise((_, rejectWrite) => { reject = rejectWrite; }));
    fireEvent.click(control);
    expect(control.getAttribute('aria-checked')).toBe('false');
    expect(host.request).toHaveBeenCalledWith('setPref', { key: 'composer.historyRecall', value: true });
    await act(() => reject(Object.assign(new Error('server rejected write'), { commandRejected: true })));
    expect(control.getAttribute('aria-checked')).toBe('false');
    const panel = screen.getByRole('region', { name: 'settings.nav.general' });
    expect(within(panel).getByRole('alert').textContent).toBe('settings.input.saveFailed');
  } finally {
    input.dispose();
    host.connection.dispose();
  }
  expect(host.listeners.size).toBe(0);
});

test('notification rendering keeps a newer event when a pending refresh returns', async () => {
  const host = settingsHost();
  const onPc = vi.fn();
  let reply!: (status: object) => void;
  host.request.mockImplementationOnce(() => new Promise(resolve => { reply = resolve; }));
  const notifications = createNotificationSettings(host.connection, onPc);
  try {
    renderFrame({ route: { area: 'settings', path: ['notify'] }, desktopSettings: { notifications } });
    const on = { pc: { done: true, reply: true, failed: true }, devices: [], relayConnected: true };
    const off = { ...on, pc: { ...on.pc, done: false } };
    const [done] = await screen.findAllByRole('switch');
    await waitFor(() => expect(host.request).toHaveBeenCalledWith('notifyStatus'));
    act(() => host.emit({ type: 'notifyStatus', status: off }));
    await act(() => reply(on));
    expect(done.getAttribute('aria-checked')).toBe('false');
    expect(onPc.mock.calls).toEqual([[off.pc]]);
    host.request.mockResolvedValueOnce(on);
    fireEvent.click(done);
    await act(async () => {});
    expect(host.request).toHaveBeenCalledWith('setNotifyPc', { done: true });
    expect(done.getAttribute('aria-checked')).toBe('true');
  } finally {
    notifications.dispose();
    host.connection.dispose();
  }
});

test('usage reads the shared source only after opening the page and unsubscribes on close', async () => {
  const result = {
    label: 'Codex usage', quota: { windows: [{ label: 'Weekly window', usedPercent: 30 }] },
    local: { error: 'Local usage unavailable' },
  };
  const readUsage = vi.fn().mockResolvedValue(result);
  const request = vi.fn().mockResolvedValue({ ...result, quota: { windows: [{ label: 'Refreshed window', usedPercent: 40 }] } });
  const source = createUsageSource(request, { readUsage });
  const stop = vi.fn();
  const originalOnResult = source.onResult;
  vi.spyOn(source, 'onResult').mockImplementation(listener => {
    const unsubscribe = originalOnResult(listener);
    return () => { unsubscribe(); stop(); };
  });
  const endpoints = vi.fn().mockResolvedValue([]);
  try {
    const { connections } = fakeConnections();
    const { props, update } = renderFrame({
      desktopSettings: { setup: { connections, recheck: async () => {} }, usage: { source, backends: [{ id: 'codex', label: 'Codex' }], endpoints } } });
    // 使用量は接続先のページのタブ。エージェントのタブを開いただけでは読まない
    update({ route: { area: 'settings', path: ['connections'] } });
    expect(await screen.findByRole('button', { name: 'settings.agents.recheck' }, { timeout: 5000 })).toBeDefined();
    expect(readUsage).not.toHaveBeenCalled();
    // 前の住所（設定 › エージェントの使用量）でも、使用量のタブが開く
    update({ route: currentFrameRoute({ area: 'settings', path: ['setup', 'usage'] }) });
    expect(await screen.findByText('Weekly window')).toBeDefined();
    expect(within(props.outlets.settingsBody).getByRole('tab', { selected: true }).textContent).toBe('settings.tab.usage');
    expect(source.get('codex')).toEqual(result);
    expect(readUsage).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'settings.usage.refresh' }));
    expect(await screen.findByText('Refreshed window')).toBeDefined();
    expect(request).toHaveBeenCalledWith('invoke', { op: 'delegation.usageRefresh', args: { backend: 'codex' } });
    update({ route: { area: 'chats', path: [] } });
    expect(screen.queryByText('Refreshed window')).toBeNull();
    expect(stop).toHaveBeenCalledOnce();
    expect(source.get('codex').quota.windows[0].label).toBe('Refreshed window');
  } finally { source.dispose(); }
});

test('the operation permissions route focuses allowed sites and saves through settings.set', async () => {
  const host = settingsHost();
  const source = createBrowserSettings(host.transport, { prefs: {}, chromeCapability: null, chromeWaiting: [] });
  const origin = 'https://preview.example.invalid';
  try {
    const { props, update } = renderFrame({
      desktopSettings: { browser: { source, available: false, getAgentLabel: id => id } } });
    fireEvent.click(screen.getByRole('button', { name: 'settings.nav.access' }));
    expect(props.onNavigate).toHaveBeenCalledWith({ area: 'settings', path: ['access'] });
    act(() => host.emit({ type: 'prefs', prefs: { confirmExternalLoads: true, confirmAgentSites: true, agentSitePermissions: [{ origin, mode: 'ask' }] } }));
    update({ route: { area: 'settings', path: ['access', 'browser', 'confirmation'] } });
    const allowed = await screen.findByRole('heading', { name: 'settings.browser.confirm.sites' });
    expect(document.activeElement).toBe(allowed);
    const group = screen.getByRole('group', { name: origin });
    const button = within(group).getByRole('button', { name: 'settings.browser.confirm.always' });
    await act(async () => { fireEvent.click(button); });
    expect(button.getAttribute('aria-pressed')).toBe('true');
    expect(host.request).toHaveBeenCalledWith('invoke', { op: 'settings.set', args: { key: 'browserSites', value: [{ origin, mode: 'always' }], scope: 'host' } });
    fireEvent.click(screen.getByRole('button', { name: 'settings.operationAccess.addSite' }));
    const siteInput = await screen.findByLabelText('settings.operationAccess.siteField');
    fireEvent.change(siteInput, { target: { value: 'docs.example.invalid' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'settings.operationAccess.add' })); });
    expect(host.request).toHaveBeenCalledWith('invoke', {
      op: 'settings.set',
      args: { key: 'browserSites', value: [{ origin, mode: 'always' }, { origin: 'https://docs.example.invalid', mode: 'always' }], scope: 'host' },
    });
  } finally { source.dispose(); host.connection.dispose(); }
  expect(host.listeners.size).toBe(0);
});

test('operation permissions hide browser controls when off and protect required Chrome profiles', async () => {
  const host = settingsHost();
  const source = createBrowserSettings(host.transport, { prefs: {
    confirmAgentSites: true, confirmExternalLoads: true,
    chromeNewProfile: { browser: 'chrome', dir: 'Default' },
    chromeProfiles: [{ browser: 'chrome', dir: 'Default' }, { browser: 'chrome', dir: 'Profile 1' }],
  }, chromeCapability: 'available', chromeWaiting: [] });
  const profiles = [
    { browser: 'chrome', dir: 'Default', name: 'Default' },
    { browser: 'chrome', dir: 'Profile 1', name: 'Work' },
  ];
  host.request.mockImplementation(async (command: string, args?: any) => {
    if (command === 'invoke' && args?.op === 'browser.listProfiles') return { profiles };
    return {};
  });
  try {
    const { update } = renderFrame({ desktopSettings: { browser: { source, available: true, getAgentLabel: id => id } } });
    update({ route: { area: 'settings', path: ['access', 'browser'] } });
    const toggle = await screen.findByRole('button', { name: /settings\.browser\.profiles\.title/ });
    fireEvent.click(toggle);
    const switches = await screen.findAllByRole('switch', { name: 'settings.operationAccess.allowProfile' });
    expect(switches.map(item => item.getAttribute('aria-disabled'))).toEqual(['true', null]);
    expect(switches[0].title).toBe('settings.operationAccess.defaultLocked');
    fireEvent.click(switches[0]);
    expect(setSettingCalls(host)).toEqual([]);
    expect(screen.getByRole('combobox', { name: 'settings.browser.agentBrowser.idleClose.label' })).toBeDefined();
    const access = screen.getByRole('combobox', { name: 'settings.browser.access' });
    await act(async () => { fireEvent.change(access, { target: { value: 'off' } }); });
    expect(screen.queryByRole('combobox', { name: 'settings.browser.agentBrowser.idleClose.label' })).toBeNull();
    expect(screen.queryByRole('button', { name: /settings\.browser\.profiles\.title/ })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'settings.browser.confirm.sites' })).toBeNull();
  } finally { source.dispose(); host.connection.dispose(); }
});

test('browser settings save the bot and routine Chrome window reuse and background choices', async () => {
  const host = settingsHost();
  const source = createBrowserSettings(host.transport, { prefs: {}, chromeCapability: null, chromeWaiting: [] });
  host.request.mockImplementation(async () => ({}));
  try {
    const { update } = renderFrame({ desktopSettings: { browser: { source, available: true, getAgentLabel: id => id } } });
    update({ route: { area: 'settings', path: ['access', 'browser'] } });
    const reuse = await screen.findByRole('combobox', { name: 'settings.browser.agentBrowser.windowReuse.label' }) as HTMLSelectElement;
    expect(reuse.value).toBe('bot');
    await act(async () => { fireEvent.change(reuse, { target: { value: 'routine' } }); });
    expect(host.request).toHaveBeenLastCalledWith('invoke', { op: 'settings.set', args: { key: 'chromeWindowReuse', scope: 'host', value: 'routine' } });
    expect(reuse.value).toBe('routine');
    const background = screen.getByRole('switch', { name: 'settings.browser.agentBrowser.windowBackground.label' });
    expect(background.getAttribute('aria-checked')).toBe('true');
    await act(async () => { fireEvent.click(background); });
    expect(host.request).toHaveBeenLastCalledWith('invoke', { op: 'settings.set', args: { key: 'chromeWindowBackground', scope: 'host', value: false } });
    expect(background.getAttribute('aria-checked')).toBe('false');
    const access = screen.getByRole('combobox', { name: 'settings.browser.access' });
    await act(async () => { fireEvent.change(access, { target: { value: 'off' } }); });
    expect(screen.queryByRole('combobox', { name: 'settings.browser.agentBrowser.windowReuse.label' })).toBeNull();
    expect(screen.queryByRole('switch', { name: 'settings.browser.agentBrowser.windowBackground.label' })).toBeNull();
  } finally { source.dispose(); host.connection.dispose(); }
});

test('browser rows reset to their defaults, a malformed site is refused in the dialog, and a failed save shows its reason', async () => {
  const host = settingsHost();
  const source = createBrowserSettings(host.transport, {
    prefs: { confirmExternalLoads: true, confirmAgentSites: true, chromeIdleCloseMinutes: 360 }, chromeCapability: null, chromeWaiting: [],
  });
  let fail = false;
  host.request.mockImplementation(async () => { if (fail) throw new Error('disk full'); return {}; });
  const calls = (op: string) => host.request.mock.calls.filter(([command, args]) => command === 'invoke' && (args as any)?.op === op).map(([, args]) => (args as any).args);
  try {
    const { update } = renderFrame({ desktopSettings: { browser: { source, available: true, getAgentLabel: id => id } } });
    update({ route: { area: 'settings', path: ['access', 'browser'] } });
    const idle = await screen.findByRole('combobox', { name: 'settings.browser.agentBrowser.idleClose.label' }) as HTMLSelectElement;
    expect([...idle.options].map(option => Number(option.value))).toEqual([5, 15, 30, 60, 180, 360, 720, 1440, 0]);
    expect(idle.value).toBe('360');
    await act(async () => { fireEvent.click(idle.closest('.setting-row')!.querySelector('.setting-row-reset')!); });
    expect(calls('settings.reset')).toContainEqual(expect.objectContaining({ key: 'chromeIdleCloseMinutes' }));

    fireEvent.click(screen.getByRole('button', { name: 'settings.operationAccess.addSite' }));
    fireEvent.change(await screen.findByLabelText('settings.operationAccess.siteField'), { target: { value: 'not a site' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'settings.operationAccess.add' })); });
    expect(screen.getByText('settings.operationAccess.siteInvalid')).toBeDefined();
    expect(calls('settings.set')).toEqual([]);

    fail = true;
    await act(async () => { fireEvent.change(idle, { target: { value: '5' } }); });
    await waitFor(() => expect(screen.getByText('settings.browser.saveFailed')).toBeDefined());
  } finally { source.dispose(); host.connection.dispose(); }
});

test('the background-window switch is offered only when the host is macOS or its OS is unknown', async () => {
  const host = settingsHost();
  const source = createBrowserSettings(host.transport, { prefs: {}, chromeCapability: null, chromeWaiting: [] });
  const row = () => screen.queryByRole('switch', { name: 'settings.browser.agentBrowser.windowBackground.label' });
  try {
    const { update } = renderFrame({ desktopSettings: { browser: { source, available: true, getAgentLabel: id => id } } });
    update({ route: { area: 'settings', path: ['access', 'browser'] } });
    await screen.findByRole('combobox', { name: 'settings.browser.agentBrowser.windowReuse.label' });
    expect(row()).not.toBeNull();
    act(() => source.receiveHost(null, 'win32'));
    expect(row()).toBeNull();
    act(() => source.receiveHost(null, 'darwin'));
    expect(row()).not.toBeNull();
  } finally { source.dispose(); host.connection.dispose(); }
});

test('the last usable Chrome profile cannot be turned off, and the list opens in place under its row', async () => {
  const host = settingsHost();
  const source = createBrowserSettings(host.transport, { prefs: {
    confirmAgentSites: true,
    chromeProfiles: [{ browser: 'chrome', dir: 'Default' }],
  }, chromeCapability: 'available', chromeWaiting: [] });
  host.request.mockImplementation(async (command: string, args?: any) => {
    if (command === 'invoke' && args?.op === 'browser.listProfiles') return { profiles: [{ browser: 'chrome', dir: 'Default', name: 'Default' }] };
    return {};
  });
  try {
    const { update } = renderFrame({ desktopSettings: { browser: { source, available: true, getAgentLabel: id => id } } });
    update({ route: { area: 'settings', path: ['access', 'browser'] } });
    const opener = await screen.findByRole('button', { name: /settings\.browser\.profiles\.title/ });
    expect(opener.textContent).toContain('settings.browser.profiles.lastUsed');
    fireEvent.click(opener);
    expect(opener.getAttribute('aria-expanded')).toBe('true');
    // 既定を選んでいない間は「既定」の印が無く、既定にするボタンが出る
    expect(screen.queryByText('settings.operationAccess.defaultBadge')).toBeNull();
    expect(screen.getByRole('button', { name: 'settings.operationAccess.makeDefault' })).toBeDefined();
    const last = screen.getByRole('switch', { name: 'settings.operationAccess.allowProfile' });
    expect(last.getAttribute('aria-disabled')).toBe('true');
    expect(last.title).toBe('settings.operationAccess.lastLocked');
    fireEvent.click(last);
    expect(setSettingCalls(host)).toEqual([]);
    // 一覧の中の Escape は一覧だけを閉じ、開いたボタンへ戻る
    last.focus();
    fireEvent.keyDown(last, { key: 'Escape' });
    expect(screen.queryByRole('switch', { name: 'settings.operationAccess.allowProfile' })).toBeNull();
    expect(document.activeElement).toBe(opener);
  } finally { source.dispose(); host.connection.dispose(); }
});

test('computer access saves enabled/allowAllApps flags, adds apps, and hides lists when off', async () => {
  const host = settingsHost();
  const device = createDeviceSettings({
    transport: host.transport, connection: host.connection,
    initialLocale: { setting: 'ja', lang: 'ja' }, initialTheme: 'auto', applyTheme: vi.fn(),
  });
  const source = createBrowserSettings(host.transport, { prefs: {}, chromeCapability: null, chromeWaiting: [] });
  host.request.mockImplementation(async (command: string, args?: any) => {
    if (command === 'setPref' && args?.key === 'computerUse') return { computerUse: args.value };
    if (command === 'invoke' && args?.op === 'apiKeys.list') return { keys: [] };
    return {};
  });
  try {
    const { update } = renderFrame({ desktopSettings: { browser: { source, available: true, getAgentLabel: id => id }, device } });
    update({ route: { area: 'settings', path: ['access', 'computer'] } });
    const access = await screen.findByRole('combobox', { name: 'settings.computer.access' }) as HTMLSelectElement;
    expect(access.value).toBe('ask');
    expect(screen.getByRole('list', { name: 'settings.computer.allowedTitle' })).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'settings.operationAccess.addApp' }));
    fireEvent.change(await screen.findByLabelText('settings.operationAccess.appName'), { target: { value: 'Notepad' } });
    fireEvent.change(screen.getByLabelText('settings.operationAccess.appLocation'), { target: { value: 'C:\\Windows\\System32\\notepad.exe' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'settings.operationAccess.add' })); });
    expect(host.request).toHaveBeenCalledWith('setPref', {
      key: 'computerUse',
      value: expect.objectContaining({
        enabled: true, allowAllApps: false,
        alwaysAllowed: [expect.objectContaining({ id: 'exe:c:/windows/system32/notepad.exe', kind: 'exe', name: 'Notepad' })],
      }),
    });
    expect(screen.getByText('C:\\Windows\\System32\\notepad.exe')).toBeDefined();
    await act(async () => { fireEvent.click(document.querySelector('.oa-ent .oa-remove')!); });
    expect(host.request).toHaveBeenLastCalledWith('setPref', { key: 'computerUse', value: expect.objectContaining({ alwaysAllowed: [] }) });
    await act(async () => { fireEvent.change(access, { target: { value: 'always' } }); });
    expect(host.request).toHaveBeenCalledWith('setPref', {
      key: 'computerUse',
      value: expect.objectContaining({ enabled: true, allowAllApps: true }),
    });
    expect(screen.queryByRole('list', { name: 'settings.computer.allowedTitle' })).toBeNull();
    await act(async () => { fireEvent.change(access, { target: { value: 'off' } }); });
    expect(host.request).toHaveBeenCalledWith('setPref', {
      key: 'computerUse',
      value: expect.objectContaining({ enabled: false, allowAllApps: false }),
    });
    expect(screen.queryByRole('list', { name: 'settings.computer.allowedTitle' })).toBeNull();
  } finally { source.dispose(); device.dispose(); host.connection.dispose(); }
});

const setSettingCalls = (host: { request: { mock: { calls: unknown[][] } } }) => host.request.mock.calls
  .filter(([command, args]) => command === 'invoke' && ['settings.set', 'settings.reset'].includes((args as any)?.op))
  .map(([, args]) => ({ op: (args as any).op, key: (args as any).args.key, value: (args as any).args.value }));

function profileScreen(prefs: Record<string, unknown>, profiles: { browser: string; dir: string; name: string }[]) {
  const host = settingsHost();
  const source = createBrowserSettings(host.transport, { prefs, chromeCapability: 'available', chromeWaiting: [] });
  host.request.mockImplementation(async (command: string, args?: any) => {
    if (command === 'invoke' && args?.op === 'browser.listProfiles') return { profiles };
    return {};
  });
  const { update } = renderFrame({ desktopSettings: { browser: { source, available: true, getAgentLabel: id => id } } });
  update({ route: { area: 'settings', path: ['access', 'browser'] } });
  return { host, source };
}

const THREE = [
  { browser: 'chrome', dir: 'Default', name: 'Default' },
  { browser: 'chrome', dir: 'Profile 1', name: 'Work' },
  { browser: 'chrome', dir: 'Profile 2', name: 'Home' },
];
const ref = (dir: string) => ({ browser: 'chrome', dir });

test('toggling or removing an allowed site keeps the other rows in their original order', async () => {
  const host = settingsHost();
  const source = createBrowserSettings(host.transport, { prefs: {}, chromeCapability: null, chromeWaiting: [] });
  const a = 'https://a.example.invalid';
  const b = 'https://b.example.invalid';
  const c = 'https://c.example.invalid';
  try {
    const { update } = renderFrame({ desktopSettings: { browser: { source, available: false, getAgentLabel: id => id } } });
    act(() => host.emit({ type: 'prefs', prefs: { confirmExternalLoads: true, confirmAgentSites: true,
      agentSitePermissions: [{ origin: a, mode: 'ask' }, { origin: b, mode: 'always' }, { origin: c, mode: 'ask' }] } }));
    update({ route: { area: 'settings', path: ['access', 'browser'] } });
    const groupA = await screen.findByRole('group', { name: a });
    await act(async () => { fireEvent.click(within(groupA).getByRole('button', { name: 'settings.browser.confirm.always' })); });
    expect(host.request).toHaveBeenLastCalledWith('invoke', { op: 'settings.set', args: { key: 'browserSites', scope: 'host',
      value: [{ origin: a, mode: 'always' }, { origin: b, mode: 'always' }, { origin: c, mode: 'ask' }] } });
    await act(async () => { fireEvent.click(within(screen.getByRole('group', { name: b })).getByRole('button', { name: 'settings.browser.confirm.ask' })); });
    expect(host.request).toHaveBeenLastCalledWith('invoke', { op: 'settings.set', args: { key: 'browserSites', scope: 'host',
      value: [{ origin: a, mode: 'always' }, { origin: b, mode: 'ask' }, { origin: c, mode: 'ask' }] } });
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'settings.operationAccess.removeSite' })[0]); });
    expect(host.request).toHaveBeenLastCalledWith('invoke', { op: 'settings.set', args: { key: 'browserSites', scope: 'host',
      value: [{ origin: b, mode: 'ask' }, { origin: c, mode: 'ask' }] } });
  } finally { source.dispose(); host.connection.dispose(); }
});

test('an unchecked non-default profile is saved as the narrower chromeProfiles list', async () => {
  const { host, source } = profileScreen({ confirmAgentSites: true, chromeNewProfile: ref('Default'),
    chromeProfiles: [ref('Default'), ref('Profile 1'), ref('Profile 2')] }, THREE);
  try {
    fireEvent.click(await screen.findByRole('button', { name: /settings\.browser\.profiles\.title/ }));
    const switches = await screen.findAllByRole('switch', { name: 'settings.operationAccess.allowProfile' });
    expect(switches.map(item => item.getAttribute('aria-disabled'))).toEqual(['true', null, null]);
    await act(async () => { fireEvent.click(switches[1]); });
    expect(setSettingCalls(host)).toEqual([{ op: 'settings.set', key: 'chromeProfiles', value: [ref('Default'), ref('Profile 2')] }]);
  } finally { source.dispose(); host.connection.dispose(); }
});

test('making a not-yet-usable profile the default allows it first, then saves the default', async () => {
  const { host, source } = profileScreen({ confirmAgentSites: true, chromeNewProfile: ref('Default'),
    chromeProfiles: [ref('Default')] }, THREE);
  try {
    fireEvent.click(await screen.findByRole('button', { name: /settings\.browser\.profiles\.title/ }));
    // 既定のプロフィールの行には「既定にする」が出ない
    const makeDefault = await screen.findAllByRole('button', { name: 'settings.operationAccess.makeDefault' });
    expect(makeDefault).toHaveLength(2);
    await act(async () => { fireEvent.click(makeDefault[0]); });
    expect(setSettingCalls(host)).toEqual([
      { op: 'settings.set', key: 'chromeProfiles', value: [ref('Default'), ref('Profile 1')] },
      { op: 'settings.set', key: 'chromeNewProfile', value: ref('Profile 1') },
    ]);
  } finally { source.dispose(); host.connection.dispose(); }
});

test('resetting the Chrome profiles clears the usable list before the default', async () => {
  const { host, source } = profileScreen({ confirmAgentSites: true, chromeNewProfile: ref('Profile 1'),
    chromeProfiles: [ref('Default'), ref('Profile 1')] }, THREE);
  try {
    await screen.findByRole('button', { name: /settings\.browser\.profiles\.title/ });
    const reset = document.querySelector('.oa-profile-row .setting-row-reset') as HTMLElement;
    await act(async () => { fireEvent.click(reset); });
    expect(setSettingCalls(host)).toEqual([
      { op: 'settings.reset', key: 'chromeProfiles', value: undefined },
      { op: 'settings.reset', key: 'chromeNewProfile', value: undefined },
    ]);
  } finally { source.dispose(); host.connection.dispose(); }
});

test('profile notes are edited in the profile list and saved as chromeProfileNotes on blur', async () => {
  const { host, source } = profileScreen({ confirmAgentSites: true,
    chromeProfileNotes: [{ ...ref('Profile 1'), note: 'work account' }] }, THREE);
  try {
    fireEvent.click(await screen.findByRole('button', { name: /settings\.browser\.profiles\.title/ }));
    const inputs = await screen.findAllByPlaceholderText('settings.browser.profiles.notePlaceholder') as HTMLInputElement[];
    expect(inputs.map(input => input.value)).toEqual(['', 'work account', '']);
    fireEvent.change(inputs[2], { target: { value: '  home PC  ' } });
    expect(host.request).not.toHaveBeenCalledWith('invoke', expect.objectContaining({ args: expect.objectContaining({ key: 'chromeProfileNotes' }) }));
    await act(async () => { fireEvent.blur(inputs[2]); });
    expect(setSettingCalls(host)).toEqual([{ op: 'settings.set', key: 'chromeProfileNotes',
      value: [{ ...ref('Profile 1'), note: 'work account' }, { ...ref('Profile 2'), note: 'home PC' }] }]);
    await act(async () => { fireEvent.change(inputs[1], { target: { value: '' } }); fireEvent.blur(inputs[1]); });
    expect(setSettingCalls(host).at(-1)).toEqual({ op: 'settings.set', key: 'chromeProfileNotes', value: [{ ...ref('Profile 2'), note: 'home PC' }] });
  } finally { source.dispose(); host.connection.dispose(); }
});

test('the Chrome connection row connects and disconnects, and is hidden when off unless connected', async () => {
  const host = settingsHost();
  const source = createBrowserSettings(host.transport, { prefs: {}, chromeCapability: 'available', chromeWaiting: [] });
  host.request.mockImplementation(async (command: string, args?: any) => {
    if (command === 'chromeStatus') return { state: 'off' };
    if (command === 'invoke' && args?.op === 'browser.listProfiles') return { profiles: [] };
    return {};
  });
  try {
    const { update } = renderFrame({ desktopSettings: { browser: { source, available: true, getAgentLabel: id => id } } });
    update({ route: { area: 'settings', path: ['access', 'browser'] } });
    const connect = await screen.findByRole('button', { name: 'settings.browser.agentBrowser.off.connect' });
    // 何につなぐのかと、つないだ間の帯は、つながる前から「？」で読める
    expect(document.querySelector('.oa-conn .help-tip')?.getAttribute('data-tip')).toBe('settings.browser.agentBrowser.help');
    await act(async () => { fireEvent.click(connect); });
    expect(host.request).toHaveBeenCalledWith('chromeConnect');
    act(() => host.emit({ type: 'chromeBrowser', state: 'connected', product: 'Chrome/131.0.1' }));
    const disconnect = await screen.findByRole('button', { name: 'settings.browser.agentBrowser.connected.disconnect' });
    await act(async () => { fireEvent.click(disconnect); });
    expect(host.request).toHaveBeenCalledWith('chromeDisconnect');
    const access = screen.getByRole('combobox', { name: 'settings.browser.access' });
    await act(async () => { fireEvent.change(access, { target: { value: 'off' } }); });
    expect(screen.queryByRole('button', { name: 'settings.browser.agentBrowser.connected.disconnect' })).not.toBeNull();
    act(() => host.emit({ type: 'chromeBrowser', state: 'off' }));
    expect(screen.queryByRole('button', { name: 'settings.browser.agentBrowser.off.connect' })).toBeNull();
    await act(async () => { fireEvent.change(access, { target: { value: 'always' } }); });
    expect(screen.queryByRole('button', { name: 'settings.browser.agentBrowser.off.connect' })).not.toBeNull();
  } finally { source.dispose(); host.connection.dispose(); }
});

test('the Chrome connection row shows the waiting-for-permission state and offers no auto-answer switch', async () => {
  const host = settingsHost();
  const source = createBrowserSettings(host.transport, { prefs: {}, chromeCapability: 'available', chromeWaiting: ['Claude Code'] });
  host.request.mockImplementation(async (command: string, args?: any) => {
    if (command === 'chromeStatus') return { state: 'permission', product: 'Chrome/131.0.1' };
    if (command === 'invoke' && args?.op === 'browser.listProfiles') return { profiles: [] };
    return {};
  });
  try {
    const { update } = renderFrame({ desktopSettings: { browser: { source, available: true, getAgentLabel: id => id } } });
    update({ route: { area: 'settings', path: ['access', 'browser'] } });
    expect(await screen.findByText('settings.browser.agentBrowser.waiting')).not.toBeNull();
    expect(document.body.textContent).not.toContain('autoAllow');
    expect(host.request).not.toHaveBeenCalledWith('invoke', expect.objectContaining({ args: expect.objectContaining({ key: 'chromeAutoAllow' }) }));
  } finally { source.dispose(); host.connection.dispose(); }
});

test('the Chrome setup state offers turning it on, giving up, and the manual steps behind a disclosure', async () => {
  const host = settingsHost();
  const source = createBrowserSettings(host.transport, { prefs: {}, chromeCapability: 'available', chromeWaiting: [] });
  host.request.mockImplementation(async (command: string, args?: any) => {
    if (command === 'chromeStatus') return { state: 'setup', enable: true };
    if (command === 'invoke' && args?.op === 'browser.listProfiles') return { profiles: [] };
    return {};
  });
  const K = 'settings.browser.agentBrowser.';
  try {
    const { update } = renderFrame({ desktopSettings: { browser: { source, available: true, getAgentLabel: id => id } } });
    update({ route: { area: 'settings', path: ['access', 'browser'] } });
    const enable = await screen.findByRole('button', { name: K + 'enable.connect' });
    await act(async () => { fireEvent.click(enable); });
    expect(host.request).toHaveBeenCalledWith('chromeEnable');
    expect(screen.queryByText('chrome://inspect/#remote-debugging')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: K + 'enable.manual' }));
    expect(screen.getByText('chrome://inspect/#remote-debugging')).toBeDefined();
    expect(screen.getByRole('button', { name: K + 'setup.copy' })).toBeDefined();
    // 一度オンにすれば残ることも、手順と一緒に出す
    expect(screen.getByText(K + 'setup.note')).toBeDefined();
    // 自分でオンにするしかないときは、手順とコピーをはじめから出す
    act(() => host.emit({ type: 'chromeBrowser', state: 'setup', assist: 'enable-failed', enable: true, enableReason: 'screen-permission' }));
    expect(screen.getByText(K + 'enable.failed')).toBeDefined();
    expect(screen.getByText(K + 'enable.macScreenPermission')).toBeDefined();
    expect(screen.queryByRole('button', { name: K + 'enable.manual' })).toBeNull();
    expect(screen.getByRole('button', { name: K + 'setup.copy' })).toBeDefined();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: K + 'denied.retry' })); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: K + 'giveUp' })); });
    expect(host.request).toHaveBeenLastCalledWith('chromeDisconnect');
  } finally { source.dispose(); host.connection.dispose(); }
});

test('a blocked preview origin can be permitted from the allowed sites list', async () => {
  const origin = 'https://cdn.example.invalid';
  const frame = document.createElement('iframe');
  frame.className = 'visualize-frame';
  document.body.append(frame);
  const restore = configurePreviewConfirmation({ getPrefs: () => ({ confirmExternalLoads: true }), openSettings: () => {}, mountNotice: null });
  confirmedPreview(frame, () => '<p></p>');
  receivePreviewViolation({ source: frame.contentWindow, data: { type: 'pleiad-preview-blocked', url: `${origin}/x.js` } });
  const host = settingsHost();
  const source = createBrowserSettings(host.transport, { prefs: { confirmExternalLoads: true, confirmAgentSites: true }, chromeCapability: null, chromeWaiting: [] });
  try {
    const { update } = renderFrame({ desktopSettings: { browser: { source, available: false, getAgentLabel: id => id } } });
    update({ route: { area: 'settings', path: ['access', 'browser'] } });
    act(() => host.emit({ type: 'prefs', prefs: { confirmExternalLoads: true, confirmAgentSites: true } }));
    expect(await screen.findByRole('heading', { name: 'settings.browser.confirm.stopped' })).toBeDefined();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'settings.operationAccess.permitSite' })); });
    expect(host.request).toHaveBeenCalledWith('invoke', { op: 'settings.set', args: { key: 'browserSites', scope: 'host', value: [{ origin, mode: 'always' }] } });
    act(() => host.emit({ type: 'prefs', prefs: { confirmExternalLoads: true, confirmAgentSites: true, agentSitePermissions: [{ origin, mode: 'always' }], externalSitePermissions: [{ origin, mode: 'always' }] } }));
    expect(screen.queryByRole('heading', { name: 'settings.browser.confirm.stopped' })).toBeNull();
  } finally {
    source.dispose(); host.connection.dispose();
    releaseConfirmedPreview(frame); frame.remove(); restore();
  }
});
