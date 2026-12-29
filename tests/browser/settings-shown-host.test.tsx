// @vitest-environment jsdom
// 設定の見出しに出す PC と、本文が受け取る口が同じ PC のものか。選んだ PC の口が無い・まだ読めない間に、手元の口を渡さない。
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { t as text } from '../../web/i18n.mjs';
import { desktopSettingsEntries } from '../../web/ui/frame/desktopSettings';
import { SettingsBody } from '../../web/ui/frame/SettingsBody';
import { HostView, useHostView, useSettingsHost, useShownSources, type SettingsHosts } from '../../web/ui/frame/SettingsHost';
import { RemoteSettings } from '../../web/ui/frame/settings/RemoteSettings';
import { SelectedHostKind } from '../../web/ui/patterns/useShows';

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

test('a page whose source is missing on the shown PC says so instead of using this PC', async () => {
  const entry = desktopSettingsEntries({ apiKeys: {} as any }, t).find(item => item.id === 'secrets')!;
  const Secrets = await entry.loadBody!();
  render(<HostView.Provider value={{ remote: true, name: 'PC-B', sources: {} }}>
    <Secrets active path={[]} navigate={vi.fn()} closeList={vi.fn()} />
  </HostView.Provider>);
  expect(screen.getByText('settingsHost.failed:PC-B')).toBeTruthy();
});

test('a path to a tab that cannot be shown yet targets the PC of the tab shown instead', () => {
  const { hosts } = fakeHosts();
  let ready = false;
  const Shown = ({ tab }: { tab?: string }) => <output>{tab}:{useHostView().id}</output>;
  const entry = { id: 'remote', label: 'remote', Body: Shown, tabVisible: (tab: string) => tab === 'allow' || ready };
  const tabs = ['allow', 'hosts', 'share'].map(id => ({ id, label: id }));
  const page = { id: 'remote', entryId: 'remote', group: 'application', button: 'b', panel: 'p', label: 'remote', title: 'remote', icon: 'remote',
    hidden: false, tabs, tabIds: tabs.map(tab => tab.id), entry } as any;
  const body = (tab: string) => <SettingsBody hostId="b" place={{ page, tab, rest: [] }} scopeSource={{ hosts } as any} translate={t} plus={{} as any}
    plusSections={[] as any} onNavigate={vi.fn()} onExternal={vi.fn()} onListChange={vi.fn()} narrow={false} />;
  for (const tab of ['share', 'hosts']) {
    ready = false;
    const view = render(body(tab));
    // 「接続」に落ちている間は、見出しも扱う PC も選んだ PC（口が読めるまで本文は出ない）
    expect(view.container.querySelector('.settings-page-body')!.getAttribute('data-tab')).toBe('allow');
    expect(view.container.querySelector('.settings-page-head .settings-host')?.textContent).toBe('PC-B');
    expect(view.container.querySelector('output')).toBeNull();
    ready = true;
    view.rerender(body(tab));
    expect(view.container.querySelector('.settings-page-body')!.getAttribute('data-tab')).toBe(tab);
    expect(view.container.querySelector('.settings-page-head .settings-host')?.textContent).toBe(tab === 'hosts' ? undefined : 'PC-B');
    expect(view.container.querySelector('output')?.textContent).toBe(tab === 'hosts' ? 'hosts:own' : undefined);
    view.unmount();
  }
});

test('the device list of another PC names that PC where the list of this PC says "this PC"', () => {
  const state = { status: { enabled: true, devices: [{ id: 'phone', name: 'Phone', platform: 'ios', via: 'own', approvedBy: 'host' }],
    revoked: [{ key: 'old', name: 'Old phone', platform: 'ios', via: 'own', approvedBy: 'host', by: 'host' }] },
  plusStatus: null, hostScreen: true, reviewMode: false, busy: false, message: '', pcWorkspaces: {} };
  const source = { subscribe: () => () => {}, getSnapshot: () => state, refresh: async () => {}, closeOffer() {} } as any;
  const own = render(<HostView.Provider value={{}}><RemoteSettings source={source} tab="allow" t={t} /></HostView.Provider>);
  const values = (view: ReturnType<typeof render>) => [...view.container.querySelectorAll('.hs-detail dd')].map(node => node.textContent);
  const openAll = (view: ReturnType<typeof render>) => {
    fireEvent.click(view.container.querySelector('.hs-revoked-toggle')!);
    const out: (string | null)[] = [];
    for (const button of view.container.querySelectorAll('.setting-row-fold')) {
      fireEvent.click(button);
      out.push(...values(view));
    }
    return out;
  };
  const thisPc = text('settings.remote.detail.thisPc');
  const local = openAll(own);
  expect(local.filter(value => value === thisPc)).toHaveLength(3);
  own.unmount();
  const other = openAll(render(<HostView.Provider value={{ remote: true, name: 'PC-B' }}><SelectedHostKind.Provider value="pc">
    <RemoteSettings source={source} tab="allow" t={t} /></SelectedHostKind.Provider></HostView.Provider>));
  expect(other.filter(value => value === 'PC-B')).toHaveLength(3);
  expect(other).not.toContain(thisPc);
});
