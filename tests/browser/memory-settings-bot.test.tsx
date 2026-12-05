// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { MemorySettings, type MemorySettingsSource } from '../../web/ui/frame/settings/MemorySettings';

afterEach(cleanup);

const t = (key: string) => key;

function source(enabled: boolean, openHostSettings?: () => void) {
  const operations = {
    readEnabled: vi.fn(async () => enabled),
    readStatus: vi.fn(async () => null),
    readDirectory: vi.fn(async () => ({ bots: [] })),
    readChanges: vi.fn(async () => []),
    setPreference: vi.fn(async () => {}),
    subscribe: vi.fn(() => () => {}),
  };
  return {
    operations, getPrefs: () => ({}), learnBackend: () => null, getAuth: () => ({}), onLogin: () => {}, openBot: () => {}, openHostSettings,
  } as unknown as MemorySettingsSource;
}

test('with the bot off, the memory page says so and links to the host settings where the switch lives', async () => {
  const openHostSettings = vi.fn();
  await act(async () => { render(<MemorySettings source={source(false, openHostSettings)} t={t} />); });
  expect(screen.getByText(/settings\.memory\.botOffNote/)).toBeDefined();
  fireEvent.click(screen.getByRole('button', { name: 'settings.memory.botOffLink' }));
  expect(openHostSettings).toHaveBeenCalledTimes(1);
});

test('with the bot on there is no such notice', async () => {
  await act(async () => { render(<MemorySettings source={source(true, () => {})} t={t} />); });
  expect(screen.queryByText(/settings\.memory\.botOffNote/)).toBeNull();
});
