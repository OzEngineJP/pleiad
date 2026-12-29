// @vitest-environment jsdom
// 設定の見出しに出す PC と、本文が受け取る口が同じ PC のものか。選んだ PC の口が無い・まだ読めない間に、手元の口を渡さない。
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { desktopSettingsEntries } from '../../web/ui/frame/desktopSettings';
import { HostView, useSettingsHost, useShownSources, type SettingsHosts } from '../../web/ui/frame/SettingsHost';
import { SelectedHostKind } from '../../web/ui/patterns/useShows';
import { createRemoteSettings } from '../../web/remote-settings-source.mjs';
import { createSharingSettings } from '../../web/sharing-settings-source.mjs';

afterEach(cleanup);

const names: Record<string, string> = { own: 'この PC', b: 'PC-B', c: 'PC-C' };
const t = (key: string, values?: Record<string, string | number>) => values ? `${key}:${Object.values(values).join(',')}` : key;

/** open の返事を試験から出せるホストの一覧 */
function fakeHosts() {
  const opens: { id: string; answer(): void }[] = [];
  const targets = new Map<string, any>();
  const target = (id: string) => {
    if (!targets.has(id)) targets.set(id, { hostId: id, state: 'ready', kind: 'pc', retry() {}, approve() {}, wake() {},
      pending: { waiting: () => false, getSnapshot: () => ({ jobs: [], reads: new Map() }) } });
    return targets.get(id);
  };
  const hosts = {
    list: () => Object.entries(names).map(([id, name]) => ({ id, name, status: '' })), own: () => 'own', target,
    subscribe: () => () => {}, jobs: () => [], counts: () => ({ byHost: {} }),
    open: ({ hostId }: { hostId: string }) => new Promise(resolve => {
      opens.push({ id: hostId, answer: () => resolve({ setup: { marker: hostId } }) });
    }),
  } as unknown as SettingsHosts;
  return { hosts, opens };
}

const local = { setup: { marker: 'own' } } as any;
function Body() {
  const shown = useShownSources(local) as any;
  return <output>{shown.setup?.marker ?? 'none'}</output>;
}
function Page({ hosts, page, tab, hostId, scope }: { hosts: SettingsHosts; page: string; tab?: string; hostId?: string; scope?: string }) {
  const host = useSettingsHost(hosts, page, tab, scope, hostId, vi.fn(), vi.fn());
  return <><h1>{host.name}</h1>{host.position && host.button}<HostView.Provider value={host}><Body /></HostView.Provider></>;
}
const read = (view: ReturnType<typeof render>) => ({ name: view.container.querySelector('h1')!.textContent,
  button: view.container.querySelector('.settings-host')?.textContent, body: view.container.querySelector('output')!.textContent });

test('a late reply from the PC chosen before never reaches the body of the PC shown now', async () => {
  const { hosts, opens } = fakeHosts();
  const view = render(<Page hosts={hosts} page="connections" hostId="b" />);
  // 読み込み中は、手元の口も渡さない
  expect(read(view)).toEqual({ name: 'PC-B', button: 'PC-B', body: 'none' });
  view.rerender(<Page hosts={hosts} page="connections" hostId="c" />);
  await act(async () => opens.find(open => open.id === 'b')!.answer());
  expect(read(view)).toEqual({ name: 'PC-C', button: 'PC-C', body: 'none' });
  await act(async () => opens.find(open => open.id === 'c')!.answer());
  expect(read(view)).toEqual({ name: 'PC-C', button: 'PC-C', body: 'c' });
  view.rerender(<Page hosts={hosts} page="connections" />);
  expect(read(view)).toEqual({ name: 'この PC', button: 'この PC', body: 'own' });
});

test('the list of other PCs always belongs to this PC, so it has no host picker', () => {
  const { hosts } = fakeHosts();
  const view = render(<Page hosts={hosts} page="remote" tab="hosts" hostId="b" />);
  expect(read(view)).toEqual({ name: 'この PC', button: undefined, body: 'own' });
  view.rerender(<Page hosts={hosts} page="remote" tab="share" hostId="b" />);
  expect(read(view)).toEqual({ name: 'PC-B', button: 'PC-B', body: 'none' });
});

test('with another PC shown, sharing offers no control even when this PC could be shared', async () => {
  const request = vi.fn(async (command: string) => command === 'sharedHostPolicy'
    ? { cloud: false, consented: false, consentAt: null, workspacesError: null, workspaces: [] } : {});
  const sharing = createSharingSettings({ request });
  await sharing.refresh();
  const entry = desktopSettingsEntries({ sharing, remote: createRemoteSettings({ request }) }, t).find(item => item.id === 'remote')!;
  const Remote = await entry.loadBody!();
  const section = { active: true, path: [], tab: 'share', navigate: vi.fn(), closeList: vi.fn() };
  render(<HostView.Provider value={{ remote: true, name: 'PC-B', sources: { remote: createRemoteSettings({ request, selected: true }) } }}>
    <SelectedHostKind.Provider value="pc"><Remote {...section} /></SelectedHostKind.Provider>
  </HostView.Provider>);
  expect(screen.getByText('settingsHost.sharing:PC-B')).toBeTruthy();
  expect(screen.queryByRole('switch')).toBeNull();
  expect(request.mock.calls.some(([command]) => command === 'sharedHostPolicySet')).toBe(false);
});

test('a page whose source is missing on the shown PC says so instead of using this PC', async () => {
  const entry = desktopSettingsEntries({ apiKeys: {} as any }, t).find(item => item.id === 'secrets')!;
  const Secrets = await entry.loadBody!();
  render(<HostView.Provider value={{ remote: true, name: 'PC-B', sources: {} }}>
    <Secrets active path={[]} navigate={vi.fn()} closeList={vi.fn()} />
  </HostView.Provider>);
  expect(screen.getByText('settingsHost.failed:PC-B')).toBeTruthy();
});
