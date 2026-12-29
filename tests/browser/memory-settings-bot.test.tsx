// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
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

test('the row stays disabled until the current state is known', async () => {
  const { source: view } = source(undefined);
  await act(async () => { render(<MemorySettings source={view} t={t} />); });
  expect(screen.getByRole('switch', { name: 'settings.memory.botEnabled' }).hasAttribute('disabled')).toBe(true);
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
