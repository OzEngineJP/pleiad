// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { createBotEnablement } from '../../web/bot-enablement.mjs';
import { createSettingsOperations } from '../../web/settings-operations.mjs';
import { createDeviceSettings } from '../../web/ui/data/device-settings.mjs';
import { MemorySettings, type MemorySettingsSource } from '../../web/ui/frame/settings/MemorySettings';

afterEach(cleanup);

const t = (key: string) => key;

function source(botEnabled: boolean | undefined, setBot = vi.fn(async () => {})) {
  const snapshot = { botEnabled };
  const refreshBot = vi.fn(async () => {});
  const power = { subscribe: vi.fn(() => () => {}), getSnapshot: () => snapshot, refreshBot, setBot };
  return { source: { power } as unknown as MemorySettingsSource, setBot, refreshBot };
}

test('the bot power row lives in settings > bot and turns the bot off when it is on', async () => {
  const { source: view, setBot, refreshBot } = source(true);
  await act(async () => { render(<MemorySettings source={view} t={t} />); });
  const toggle = screen.getByRole('switch', { name: 'settings.memory.botEnabled' });
  expect(toggle.getAttribute('aria-checked')).toBe('true');
  expect(refreshBot).toHaveBeenCalledTimes(1);
  fireEvent.click(toggle);
  await waitFor(() => expect(setBot).toHaveBeenCalledWith(false));
});

test('the same row turns the bot on when it is off', async () => {
  const { source: view, setBot } = source(false);
  await act(async () => { render(<MemorySettings source={view} t={t} />); });
  const toggle = screen.getByRole('switch', { name: 'settings.memory.botEnabled' });
  expect(toggle.getAttribute('aria-checked')).toBe('false');
  fireEvent.click(toggle);
  await waitFor(() => expect(setBot).toHaveBeenCalledWith(true));
});

test('until the current state is known the row shows a loading placeholder, not an off switch', async () => {
  const { source: view } = source(undefined);
  await act(async () => { render(<MemorySettings source={view} t={t} />); });
  expect(screen.queryByRole('switch')).toBeNull();
  const wait = await screen.findByRole('status');
  expect(wait.getAttribute('aria-label')).toBe('pending.loading');
  // 場所取りはスイッチの寸法と角を取る（定義は web/context.css の 1 つ）
  expect(wait.firstElementChild?.classList.contains('cx-sw-wait')).toBe(true);
});

test('a read that fails ends the wait and offers to read again', async () => {
  const read = vi.fn<(options?: { timeoutMs?: number }) => Promise<boolean>>()
    .mockRejectedValueOnce(Object.assign(new Error('no reply'), { noReply: true })).mockResolvedValue(true);
  const device = createDeviceSettings({
    transport: { request: vi.fn(async () => ({})), subscribe: () => () => {} },
    connection: { operations: {} } as unknown as Parameters<typeof createDeviceSettings>[0]['connection'],
    initialLocale: { setting: 'auto', lang: 'ja' }, initialTheme: 'auto', applyTheme: vi.fn(),
    botEnablement: { read, write: async value => value },
  });
  await act(async () => { render(<MemorySettings source={{ power: device.general } as unknown as MemorySettingsSource} t={t} />); });
  // 返事の無い読み取りで待ちが残らないように、上限を付けて読む
  expect(read).toHaveBeenCalledWith({ timeoutMs: 15_000 });
  expect(screen.queryByRole('switch')).toBeNull();
  expect(screen.getByRole('alert').textContent).toContain('settings.plus.loadFailed');
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'stopped.retry' })); });
  expect(screen.getByRole('switch', { name: 'settings.memory.botEnabled' }).getAttribute('aria-checked')).toBe('true');
  expect(screen.queryByRole('alert')).toBeNull();
  device.dispose();
});

// この PC の設定の画面が使う読み方（web/ui/data/client-settings.mjs）を通しても、上限が線まで届く
test('the time limit of the read reaches the connection', async () => {
  const request = vi.fn(async () => ({ value: true }));
  await createBotEnablement(createSettingsOperations(request).invoke).read({ timeoutMs: 15_000 });
  expect(request).toHaveBeenCalledWith('invoke', { op: 'bots.enabled', args: {} }, { timeoutMs: 15_000 });
});

test('a failed change is shown beside the row', async () => {
  const setBot = vi.fn(async () => { throw new Error('boom'); });
  const { source: view } = source(true, setBot);
  await act(async () => { render(<MemorySettings source={view} t={t} />); });
  fireEvent.click(screen.getByRole('switch', { name: 'settings.memory.botEnabled' }));
  expect((await screen.findByRole('alert')).textContent).toBe('boom');
});

test('a failure that the row itself reports with a retry is not repeated below it', async () => {
  const failed = (settingFailed: boolean) => source(true, vi.fn(async () => { throw Object.assign(new Error('no host'), { settingFailed }); }));
  const { source: own } = failed(true);
  const view = render(<MemorySettings source={own} t={t} />);
  await act(async () => { fireEvent.click(screen.getByRole('switch')); });
  expect(screen.queryByRole('alert')).toBeNull();
  view.rerender(<MemorySettings source={failed(false).source} t={t} />);
  await act(async () => { fireEvent.click(screen.getByRole('switch')); });
  expect(screen.getByRole('alert').textContent).toBe('no host');
});
