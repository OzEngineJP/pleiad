// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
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

test('record-based rebuilding leaves delegated headroom editable and preserves hidden agents', async () => {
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
  const input = screen.getByRole('spinbutton', { name: 'compaction.delegatedSize' }) as HTMLInputElement;
  expect(input.disabled).toBe(false);
  fireEvent.change(input, { target: { value: '35' } });
  fireEvent.blur(input);
  await waitFor(() => expect(request).toHaveBeenCalledWith('setAutoCompaction', {
    settings: { enabled: true, minTokens: 150000, delegatedHeadroom: 35000, hiddenAgent },
  }));
  source.dispose();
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
