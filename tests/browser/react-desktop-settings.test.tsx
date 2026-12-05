// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useMemo } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { ScopedSection } from '../../web/ui/frame/settings-scope';
import { desktopSettingsEntries } from '../../web/ui/frame/desktopSettings';
import { createAutoCompactionSettings } from '../../web/ui/data/auto-compaction-settings.mjs';
import { createMemoryPageOperations } from '../../web/ui/data/memory-page-settings.mjs';
import { createDelegationPageOperations } from '../../web/ui/data/delegation-page-settings.mjs';

afterEach(cleanup);

const t = (key: string) => key;
const section = { active: true, path: [], navigate: vi.fn(), closeList: vi.fn() };

test('delegation loads on opening and restores the confirmed switch on rejection', async () => {
  const defaults = {
    enabled: true, judge: 'perplexity/pplx-decider-v1.2', avoidPercent: 80, paceLimit: 1.2,
    levels: [{ id: 't1', name: '' }], kinds: [{ id: 'trivial', name: '', desc: '' }],
    table: { trivial: ['t1', 't1', 't1'] }, tiers: { t1: [] }, efforts: { t1: { '*': 'low' } },
  };
  const read = { settings: { ...defaults, enabled: false }, defaults, candidates: [], key: {} };
  const unsubscribe = vi.fn();
  const request = vi.fn(async (command, args) => {
    if (command === 'delegationRouting') return read;
    if (command === 'invoke' && args.op === 'apiKeys.list') return { keys: [] };
    if (command === 'setDelegationRouting') throw Object.assign(new Error('rejected'), { commandRejected: true });
    throw new Error(command);
  });
  const operations = createDelegationPageOperations({ request, subscribe: () => unsubscribe });
  const source = {
    operations, labelOf: (id: string) => id, modelName: vi.fn(), modelsOf: vi.fn(), agents: () => [],
    openPage: vi.fn(), showMenu: vi.fn(), openConns: vi.fn(), openAccount: vi.fn(), recheckEndpoint: vi.fn(),
    loadEfforts: vi.fn(), createCandidateUsage: vi.fn(), workingDirectory: () => '',
  };
  const entry = desktopSettingsEntries({ delegation: source }, t).find(item => item.id === 'delegation');
  expect(request).not.toHaveBeenCalled();
  const Body = await entry!.loadBody!();
  const view = render(<Body {...section} />);
  const toggle = await screen.findByRole('switch', { name: 'routing.settings.enable' });
  expect(toggle.getAttribute('aria-checked')).toBe('false');
  fireEvent.click(toggle);
  await screen.findByText('routing.settings.saveFailed');
  expect(request).toHaveBeenCalledWith('setDelegationRouting', { settings: { enabled: true } });
  expect(toggle.getAttribute('aria-checked')).toBe('false');
  view.unmount();
  expect(unsubscribe).toHaveBeenCalledOnce();
});

test('record-based rebuilding locks the auto switch, shows only fixed values and preserves hidden agents', async () => {
  const hiddenAgent = { enabled: false, delayMinutes: 10 };
  const request = vi.fn(async (_command, args) => args.settings);
  const unsubscribe = vi.fn();
  const source = createAutoCompactionSettings({ request, subscribe: () => unsubscribe }, {
    backends: [], prefs: { contextRebuild: true, autoCompaction: { enabled: true, minTokens: 150000, hiddenAgent } },
  });
  const entry = desktopSettingsEntries({ autoCompaction: source }, t).find(item => item.id === 'autoCompaction');
  const Body = await entry!.loadBody!();
  render(<Body {...section} />);
  expect((screen.getByRole('switch', { name: 'compaction.autoEnabled' }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.queryAllByRole('spinbutton')).toHaveLength(0);
  expect(screen.getByText('compaction.fixedValues')).toBeTruthy();
  await source.changeRebuild(false);
  await waitFor(() => expect((screen.getByRole('switch', { name: 'compaction.autoEnabled' }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole('switch', { name: 'compaction.autoEnabled' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('setAutoCompaction', {
    settings: expect.objectContaining({ enabled: false, minTokens: 150000, hiddenAgent }),
  }));
  source.dispose();
  expect(unsubscribe).toHaveBeenCalledOnce();
});

test('memory reads on opening and removes its transport subscription on leaving', async () => {
  const unsubscribe = vi.fn();
  const request = vi.fn(async (_command, { op }) => {
    if (op === 'bots.list') return { bots: [] };
    if (op === 'memory.list') return [];
    if (op === 'memory.learnStatus') return { enabled: true, failure: 'failed' };
    throw new Error(op);
  });
  const read = vi.fn(async () => true);
  const operations = createMemoryPageOperations({ request, subscribe: () => unsubscribe }, { read, write: vi.fn() });
  const entry = desktopSettingsEntries({ memory: {
    operations, getPrefs: () => ({ memoryAutoLearn: true }), learnBackend: () => null, getAuth: vi.fn(),
    onLogin: vi.fn(), openBot: vi.fn(),
  } }, t).find(item => item.id === 'memory');
  expect(request).not.toHaveBeenCalled();
  const Body = await entry!.loadBody!();
  const view = render(<Body {...section} />);
  await screen.findByRole('button', { name: 'settings.memory.act.retry' });
  expect(read).toHaveBeenCalledOnce();
  view.unmount();
  expect(unsubscribe).toHaveBeenCalledOnce();
});

function ScopedDelegation({ Body, invoke, folderList = [{ id: 'D:/work/a', path: 'D:/work/a', name: 'a' }] }: {
  Body: React.ComponentType<typeof section>;
  invoke: (op: string, args?: Record<string, unknown>) => Promise<any>;
  folderList?: { id: string; path: string; name: string }[];
}) {
  const source = useMemo(() => ({ invoke }), [invoke]);
  const folders = { folders: folderList, suggestions: [], add: vi.fn() };
  return <ScopedSection scopes={['account', 'host', 'folder']} source={source} folders={folders} title="delegation" icon={null} heading={null}>
    <Body {...section} />
  </ScopedSection>;
}

test('delegation reads and writes the layer chosen in the scope band, and the policy reset clears only that field', async () => {
  const defaults = {
    enabled: true, judge: 'none', avoidPercent: 80, paceLimit: 1.2,
    levels: [{ id: 't1', name: '' }], kinds: [{ id: 'trivial', name: '', desc: '' }],
    table: { trivial: ['t1', 't1', 't1'] }, tiers: { t1: [] }, efforts: { t1: { '*': 'low' } },
  };
  const layers: Record<string, any> = {
    host: { ...defaults, avoidPercent: 60, paceLimit: 2 },
    account: { ...defaults },
    folder: { ...defaults, avoidPercent: 60, paceLimit: 2 },
  };
  const invoke = vi.fn(async (op: string, args: Record<string, any> = {}) => {
    if (op === 'settings.get') return { value: layers[args.scope], default: defaults };
    if (op === 'settings.set') {
      const next = { ...layers[args.scope] };
      for (const [key, value] of Object.entries(args.value)) next[key] = value === null ? (defaults as any)[key] : value;
      layers[args.scope] = next;
      return { value: next };
    }
    return { ok: true };
  });
  const request = vi.fn(async (command, args) => {
    if (command === 'delegationRouting') return { settings: defaults, defaults, candidates: [], key: { hasKey: true } };
    if (command === 'invoke' && args.op === 'apiKeys.list') return { keys: [] };
    throw new Error(command);
  });
  const operations = createDelegationPageOperations({ request, subscribe: () => () => {} });
  const source = {
    operations, labelOf: (id: string) => id, modelName: vi.fn(), modelsOf: vi.fn(), agents: () => [],
    openPage: vi.fn(), showMenu: vi.fn(), openConns: vi.fn(), openAccount: vi.fn(), recheckEndpoint: vi.fn(),
    loadEfforts: vi.fn(), createCandidateUsage: vi.fn(), workingDirectory: () => '',
  };
  const entry = desktopSettingsEntries({ delegation: source }, t).find(item => item.id === 'delegation');
  const Body = await entry!.loadBody!();
  render(<ScopedDelegation Body={Body as any} invoke={invoke} />);
  // この PC: 方針の ↺ は変えた項目だけに出て、押すとその項目だけを既定に戻す（書くのはこの PC の層）
  const resets = await screen.findAllByRole('button', { name: 'pattern.settingRow.resetToDefaultWithValue' });
  expect(resets).toHaveLength(2);
  fireEvent.click(resets[1]);
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('settings.set', { key: 'delegationRouting', value: { paceLimit: null }, scope: 'host' }));
  expect(layers.host.avoidPercent).toBe(60);
  expect(layers.host.paceLimit).toBe(defaults.paceLimit);
  expect(layers.account.avoidPercent).toBe(defaults.avoidPercent);
  expect(layers.folder.paceLimit).toBe(2);
  // フォルダー: 方針は読むだけ。↺ は見えても押せない（書くと拒まれる項目は、押せる所に出さない）
  const seg = () => [...document.querySelectorAll<HTMLButtonElement>('.scope-header-bar-seg button')];
  fireEvent.click(seg()[2]);
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('settings.get', expect.objectContaining({ scope: 'folder', folder: 'D:/work/a' })));
  const folderResets = await screen.findAllByRole('button', { name: 'pattern.settingRow.resetToDefaultWithValue' });
  expect(folderResets.every(button => (button as HTMLButtonElement).disabled)).toBe(true);
  // アカウント: 方針の欄そのものを出さない
  fireEvent.click(seg()[0]);
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('settings.get', expect.objectContaining({ scope: 'account' })));
  await waitFor(() => expect(screen.queryAllByRole('button', { name: 'pattern.settingRow.resetToDefaultWithValue' })).toHaveLength(0));
  expect(screen.queryByText('routing.settings.policyTitle')).toBeNull();
});

test('delegation does not read while no folder is chosen, and shows the choose-a-folder state', async () => {
  const defaults = {
    enabled: true, judge: 'none', avoidPercent: 80, paceLimit: 1.2,
    levels: [{ id: 't1', name: '' }], kinds: [{ id: 'trivial', name: '', desc: '' }],
    table: { trivial: ['t1', 't1', 't1'] }, tiers: { t1: [] }, efforts: { t1: { '*': 'low' } },
  };
  // フォルダーが 1 つも無いと、フォルダーの範囲を選んでも folder は無い（読むと core が「フォルダーが要る」と断る）
  const invoke = vi.fn(async (op: string, args: Record<string, any> = {}) => {
    if (op === 'settings.get' && args.scope === 'folder') throw new Error('folder: required for scope folder');
    if (op === 'settings.get') return { value: defaults, default: defaults, source: 'default' };
    return { ok: true };
  });
  const request = vi.fn(async (command, args) => {
    if (command === 'delegationRouting') return { settings: defaults, defaults, candidates: [], key: { hasKey: true } };
    if (command === 'invoke' && args.op === 'apiKeys.list') return { keys: [] };
    throw new Error(command);
  });
  const operations = createDelegationPageOperations({ request, subscribe: () => () => {} });
  const source = {
    operations, labelOf: (id: string) => id, modelName: vi.fn(), modelsOf: vi.fn(), agents: () => [],
    openPage: vi.fn(), showMenu: vi.fn(), openConns: vi.fn(), openAccount: vi.fn(), recheckEndpoint: vi.fn(),
    loadEfforts: vi.fn(), createCandidateUsage: vi.fn(), workingDirectory: () => '',
  };
  const entry = desktopSettingsEntries({ delegation: source }, t).find(item => item.id === 'delegation');
  const Body = await entry!.loadBody!();
  render(<ScopedDelegation Body={Body as any} invoke={invoke} folderList={[]} />);
  await screen.findByRole('switch', { name: 'routing.settings.enable' });
  const seg = () => [...document.querySelectorAll<HTMLButtonElement>('.scope-header-bar-seg button')];
  fireEvent.click(seg()[2]);
  await screen.findByText('routing.settings.folderPick');
  expect(invoke.mock.calls.some(([op, args]) => op === 'settings.get' && (args as any).scope === 'folder')).toBe(false);
  expect(screen.queryByText(/required for scope folder/)).toBeNull();
  expect(screen.queryByRole('switch', { name: 'routing.settings.enable' })).toBeNull();
  // この PC へ戻れば、もとの画面が読める
  fireEvent.click(seg()[1]);
  await screen.findByRole('switch', { name: 'routing.settings.enable' });
  expect(screen.queryByText('routing.settings.folderPick')).toBeNull();
});
