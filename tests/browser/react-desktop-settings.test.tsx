// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useMemo } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { ScopedSection } from '../../web/ui/frame/settings-scope';
import { desktopSettingsEntries } from '../../web/ui/frame/desktopSettings';
import { createDelegationPageOperations } from '../../web/ui/data/delegation-page-settings.mjs';
import { ShellToolSettings } from '../../web/ui/frame/settings/ShellToolSettings';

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

test('memory power reads on opening and removes its store subscription on leaving', async () => {
  const unsubscribe = vi.fn();
  const refreshBot = vi.fn(async () => {});
  const setBot = vi.fn(async () => {});
  const snapshot = { botEnabled: true };
  const power = {
    subscribe: () => unsubscribe,
    getSnapshot: () => snapshot,
    refreshBot, setBot,
  };
  const entry = desktopSettingsEntries({ memory: { power } }, t).find(item => item.id === 'general');
  expect(refreshBot).not.toHaveBeenCalled();
  const Body = await entry!.loadBody!();
  const view = render(<Body {...section} />);
  await screen.findByRole('switch', { name: 'settings.memory.botEnabled' });
  expect(refreshBot).toHaveBeenCalledOnce();
  view.unmount();
  expect(unsubscribe).toHaveBeenCalledOnce();
});

test('delegation usage leaves the time blank when unchecked and uses a spinner while refreshing', async () => {
  const defaults = {
    enabled: true, judge: 'perplexity/pplx-decider-v1.2', avoidPercent: 80, paceLimit: 1.2,
    levels: [{ id: 't1', name: '' }], kinds: [{ id: 'trivial', name: '', desc: '' }],
    table: { trivial: ['t1', 't1', 't1'] }, tiers: { t1: [] }, efforts: { t1: { '*': 'low' } },
  };
  const read = { settings: { ...defaults }, defaults, candidates: [], key: {}, usageRead: true, version: 'v1' };
  let resolveRefresh: ((value: typeof read) => void) | null = null;
  let reads = 0;
  const request = vi.fn(async (command, args) => {
    if (command === 'delegationRouting') {
      reads += 1;
      if (reads > 1) return await new Promise<typeof read>(resolve => { resolveRefresh = resolve; });
      return read;
    }
    if (command === 'invoke' && args.op === 'apiKeys.list') return { keys: [] };
    throw new Error(command);
  });
  const operations = createDelegationPageOperations({ request, subscribe: () => () => {} });
  const source = {
    operations, labelOf: (id: string) => id, modelName: vi.fn(), modelsOf: vi.fn(async () => ({})), agents: () => [],
    openPage: vi.fn(), showMenu: vi.fn(), openConns: vi.fn(), openAccount: vi.fn(), recheckEndpoint: vi.fn(),
    loadEfforts: vi.fn(), createCandidateUsage: vi.fn(), workingDirectory: () => '', notify: vi.fn(),
  };
  const entry = desktopSettingsEntries({ delegation: source }, t).find(item => item.id === 'delegation');
  const Body = await entry!.loadBody!();
  const view = render(<Body {...section} />);
  const refresh = await screen.findByRole('button', { name: 'routing.settings.refresh' });
  expect(view.container.textContent).not.toContain('routing.settings.usageNever');
  fireEvent.click(refresh);
  await waitFor(() => expect(refresh.querySelector('svg.rm-spin')).not.toBeNull());
  expect(refresh.getAttribute('aria-busy')).toBe('true');
  expect(refresh.textContent).not.toContain('routing.settings.refreshing');
  resolveRefresh?.(read);
  await waitFor(() => expect(refresh.querySelector('svg.rm-spin')).toBeNull());
  expect(refresh.textContent).toBe('routing.settings.refresh');
  view.unmount();
});

// 範囲の選択肢は、実際の項目（desktopSettingsEntries）が持つものをそのまま使う（帯がこの項目に出す範囲を試験が決めない）
const delegationScopes = () => {
  const scopes = desktopSettingsEntries({ delegation: {} as any, scope: { invoke: vi.fn() } }, t).find(item => item.id === 'delegation')!.scopes!;
  return scopes;
};

function ScopedDelegation({ Body, invoke, folderList = [{ id: 'D:/work/a', path: 'D:/work/a', name: 'a' }] }: {
  Body: React.ComponentType<typeof section>;
  invoke: (op: string, args?: Record<string, unknown>) => Promise<any>;
  folderList?: { id: string; path: string; name: string }[];
}) {
  const source = useMemo(() => ({ invoke }), [invoke]);
  const folders = { folders: folderList, suggestions: [], add: vi.fn() };
  return <ScopedSection scopes={delegationScopes()} source={source} folders={folders} title="delegation" icon={null} heading={null}>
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
  const resets = await screen.findAllByRole('button', { name: 'pattern.settingRow.resetNamed' });
  expect(resets).toHaveLength(2);
  fireEvent.click(resets[1]);
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('settings.set', { key: 'delegationRouting', value: { paceLimit: null }, scope: 'host' }));
  expect(layers.host.avoidPercent).toBe(60);
  expect(layers.host.paceLimit).toBe(defaults.paceLimit);
  expect(layers.account.avoidPercent).toBe(defaults.avoidPercent);
  expect(layers.folder.paceLimit).toBe(2);
  // フォルダー: 方針はこの PC の値を読むだけ。欄は押せず、↺ は出さない（書くと拒まれる項目は、押せる所に出さない）
  const seg = () => [...document.querySelectorAll<HTMLButtonElement>('.scope-header-bar-seg button')];
  // 帯は「この PC」「フォルダー」の 2 つ。アカウントの範囲は無い（委譲はこの PC のエージェント・接続先を指す）
  expect(seg()).toHaveLength(2);
  fireEvent.click(seg()[1]);
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('settings.get', expect.objectContaining({ scope: 'folder', folder: 'D:/work/a' })));
  await screen.findByText('routing.settings.policyHost');
  const policy = screen.getAllByRole('spinbutton') as HTMLInputElement[];
  expect(policy.map(input => [input.value, input.disabled])).toEqual([['60', true], ['2', true]]);
  expect(screen.queryByRole('button', { name: 'pattern.settingRow.resetNamed' })).toBeNull();
  expect(invoke.mock.calls.some(([op, args]) => op === 'settings.get' && (args as any).scope === 'account')).toBe(false);
});

test('the delegation page offers this PC and folders only, never the account', () => {
  expect(delegationScopes()).toEqual(['host', 'folder']);
  // 帯を持たない使い方（範囲の読み書きの口が無い）では、範囲そのものを持たない
  expect(desktopSettingsEntries({ delegation: {} as any }, t).find(item => item.id === 'delegation')!.scopes).toBeUndefined();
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
  fireEvent.click(seg()[1]);
  await screen.findByText('routing.settings.folderPick');
  expect(invoke.mock.calls.some(([op, args]) => op === 'settings.get' && (args as any).scope === 'folder')).toBe(false);
  expect(screen.queryByText(/required for scope folder/)).toBeNull();
  expect(screen.queryByRole('switch', { name: 'routing.settings.enable' })).toBeNull();
  // この PC へ戻れば、もとの画面が読める
  fireEvent.click(seg()[0]);
  await screen.findByRole('switch', { name: 'routing.settings.enable' });
  expect(screen.queryByText('routing.settings.folderPick')).toBeNull();
});

test('the shell page lists only agents whose own shell can be turned off, waits for the saved value, and shows a failed save', async () => {
  let release = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  let fail = false;
  const saved: Record<string, string> = { codex: 'ply' };
  const invoke = vi.fn(async (op: string, args: Record<string, any> = {}) => {
    if (op === 'settings.get') { await held; return { value: { ...saved } }; }
    if (fail) throw new Error('save unavailable');
    Object.assign(saved, args.value);
    return { ok: true };
  });
  const agents = [
    { id: 'claude', label: 'Claude Code', capabilities: { nativeShellOff: true } },
    { id: 'codex', label: 'Codex', capabilities: {} },
    { id: 'opencode', label: 'OpenCode', shellDefault: 'ply', capabilities: { nativeShellOff: true } },
  ];
  render(<ShellToolSettings source={{ agents: () => agents, invoke }} t={key => key} />);
  const switches = () => screen.getAllByRole<HTMLButtonElement>('switch');
  expect(screen.getByText('Claude Code')).toBeDefined();
  expect(screen.queryByText('Codex')).toBeNull();
  expect(switches().every(one => one.disabled)).toBe(true);
  await act(async () => { release(); });
  await waitFor(() => expect(switches().every(one => !one.disabled)).toBe(true));
  expect(switches().map(one => one.getAttribute('aria-checked'))).toEqual(['false', 'true']);
  await act(async () => { fireEvent.click(switches()[0]); });
  expect(invoke).toHaveBeenCalledWith('settings.set', { key: 'shellTool', scope: 'host', value: { claude: 'ply' } });
  await waitFor(() => expect(switches()[0].getAttribute('aria-checked')).toBe('true'));
  fail = true;
  await act(async () => { fireEvent.click(switches()[1]); });
  await waitFor(() => expect(screen.getByRole('status').textContent).toBe('settings.shell.saveFailed'));
  expect(switches()[1].getAttribute('aria-checked')).toBe('true');
});
