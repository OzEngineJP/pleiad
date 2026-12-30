// @vitest-environment jsdom
// 設定 › リモート接続 › 組織と共有（B1-8）: PC だけ出る（組織のクラウドには出さない）・同意は確かめてから送る・ワークスペースごとの作業フォルダーと秘密情報
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { desktopSettingsEntries } from '../../web/ui/frame/desktopSettings';
import { HostView } from '../../web/ui/frame/SettingsHost';
import { SelectedHostKind } from '../../web/ui/patterns/useShows';
import { settingsPageList } from '../../web/settings-pages.mjs';
import { createRemoteSettings } from '../../web/remote-settings-source.mjs';
import { createSharingSettings } from '../../web/sharing-settings-source.mjs';

afterEach(cleanup);

const t = (key: string, values?: Record<string, string | number>) => values ? `${key}:${Object.values(values).join(',')}` : key;
const section = { active: true, path: [], tab: 'share', navigate: vi.fn(), closeList: vi.fn() };
const plus = { available: true, connected: true, email: '', operator: false };
/** 設定 › リモート接続の項目。リモート接続そのものは、まだ何も読めていない状態 */
const remoteEntry = (sharing: ReturnType<typeof createSharingSettings>) =>
  desktopSettingsEntries({ sharing, remote: createRemoteSettings({ request: vi.fn(async () => ({})) }) }, t).find(item => item.id === 'remote')!;

function host(initial: Record<string, any>) {
  let view = { cloud: false, consented: false, consentAt: null, workspacesError: null, workspaces: [], ...initial };
  const request = vi.fn(async (command: string, args: Record<string, any> = {}) => {
    if (command === 'sharedHostPolicy') return view;
    if (command === 'sharedHostPolicySet') {
      if (args.consent !== undefined) view = { ...view, consented: args.consent };
      if (args.tenantId) view = { ...view, workspaces: view.workspaces.map((w: any) => w.id === args.tenantId ? { ...w, folders: args.folders, secrets: args.secrets } : w) };
      return view;
    }
    if (command === 'invoke' && args.op === 'secrets.list') {
      return { rows: [{ id: 'sec-1', kind: 'login', label: 'GitHub', env: null }, { id: 'key-1', kind: 'apiKey', label: '', env: { name: 'OPENAI_API_KEY' } }] };
    }
    throw new Error(command);
  });
  return { request };
}

test('the sharing tab shows on every PC, before and after consent (not on an organization cloud), under remote access', async () => {
  for (const [view, shown] of [[{ cloud: true }, false], [{}, true], [{ consented: true }, true]] as const) {
    const { request } = host(view);
    const source = createSharingSettings({ request });
    const entry = remoteEntry(source);
    const tabs = () => settingsPageList({ settings: [entry], plus, t }).find(page => page.id === 'remote')!.tabs.map(tab => tab.id);
    // 読む前は出さない（組織のクラウドに一瞬でも出さない）
    expect(tabs()).not.toContain('share');
    await source.refresh();
    expect(tabs().includes('share')).toBe(shown);
  }
});

test('the sharing tab stays hidden when the host cannot be read (no view)', async () => {
  const source = createSharingSettings({ request: vi.fn(async () => { throw new Error('offline'); }) });
  const entry = remoteEntry(source);
  await source.refresh();
  expect(entry.tabVisible!('share')).toBe(false);
  expect(source.getSnapshot().error).toBe('offline');
});

test('consent is sent only after confirming the dialog, and turning it off sends at once', async () => {
  const { request } = host({ workspaces: [{ id: 'T1', name: 'Team', folders: [], secrets: [] }] });
  const source = createSharingSettings({ request });
  await source.refresh();
  const Body = await remoteEntry(source).loadBody!();
  render(<Body {...section} />);
  const toggle = await screen.findByRole('switch', { name: 'settings.sharing.consent' });
  expect(screen.getByText('settings.sharing.consentNote')).toBeTruthy();
  // 同意する前は、ワークスペースの登録を出さない
  expect(screen.queryByText('Team')).toBeNull();
  fireEvent.click(toggle);
  // jsdom は showModal を開かないので、役割ではなく要素で拾う
  const dialog = await waitFor(() => document.querySelector<HTMLElement>('dialog.confirm-dialog')!);
  expect(dialog.getAttribute('aria-label')).toBe('settings.sharing.confirmTitle');
  expect(within(dialog).getByText('settings.sharing.confirmMessage')).toBeTruthy();
  expect(request.mock.calls.some(([command]) => command === 'sharedHostPolicySet')).toBe(false);
  fireEvent.click(within(dialog).getByRole('button', { name: 'settings.sharing.confirm', hidden: true }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('sharedHostPolicySet', { consent: true }));
  await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'));
  await screen.findByText('Team');
  fireEvent.click(toggle);
  await waitFor(() => expect(request).toHaveBeenCalledWith('sharedHostPolicySet', { consent: false }));
  expect(document.querySelector('dialog.confirm-dialog')).toBeNull();
});

test('with another PC selected there is no consent switch, and the consent of this PC stays unchanged', async () => {
  const { request } = host({});
  const source = createSharingSettings({ request });
  await source.refresh();
  const Body = await remoteEntry(source).loadBody!();
  render(<HostView.Provider value={{ remote: true, name: 'PC-B', sources: {} }}>
    <SelectedHostKind.Provider value="pc"><Body {...section} /></SelectedHostKind.Provider>
  </HostView.Provider>);
  expect(screen.queryByRole('switch')).toBeNull();
  expect(screen.getByText('settingsHost.sharing:PC-B')).toBeTruthy();
  expect(request.mock.calls.some(([command]) => command === 'sharedHostPolicySet')).toBe(false);
  expect(source.getSnapshot().view.consented).toBe(false);
});

test('each workspace registers its own folders and secrets (turning a secret on adds only its id to that workspace)', async () => {
  const { request } = host({ consented: true, workspaces: [
    { id: 'T1', name: 'Team', folders: ['D:/work/a'], secrets: [] },
    { id: 'T2', name: '', folders: [], secrets: ['key-1'] },
  ] });
  const chooseFolder = vi.fn(async () => 'D:/work/b');
  const source = createSharingSettings({ request, chooseFolder });
  await source.refresh();
  const Body = await remoteEntry(source).loadBody!();
  render(<Body {...section} />);
  const team = (await screen.findByRole('region', { name: 'Team' }));
  const unnamed = screen.getByRole('region', { name: 'settings.sharing.unnamed' });
  const github = await within(team).findByRole('switch', { name: 'settings.sharing.useSecret:GitHub' });
  expect(within(unnamed).getByRole('switch', { name: 'settings.sharing.useSecret:OPENAI_API_KEY' }).getAttribute('aria-checked')).toBe('true');
  fireEvent.click(github);
  await waitFor(() => expect(request).toHaveBeenCalledWith('sharedHostPolicySet', { tenantId: 'T1', folders: ['D:/work/a'], secrets: ['sec-1'] }));
  fireEvent.click(within(team).getByRole('button', { name: 'settings.sharing.addFolder' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('sharedHostPolicySet', { tenantId: 'T1', folders: ['D:/work/a', 'D:/work/b'], secrets: ['sec-1'] }));
  fireEvent.click(await within(team).findByRole('button', { name: 'settings.sharing.removeFolderNamed:D:/work/a' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('sharedHostPolicySet', { tenantId: 'T1', folders: ['D:/work/b'], secrets: ['sec-1'] }));
});
