// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { MemorySettings, type MemorySettingsSource } from '../../web/ui/frame/settings/MemorySettings';

afterEach(cleanup);

const t = (key: string) => key;

function source(enabled: boolean, openHostSettings?: () => void, status: unknown = null) {
  const operations = {
    readEnabled: vi.fn(async () => enabled),
    readStatus: vi.fn(async () => status),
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

test('when payers are refused, one line says organizing is skipped; the old-statements line only comes near the 14-day window', async () => {
  const skipped = { count: 1, personal: 0, org: 1, codes: ['pc_not_in_workspace'], since: 1, nearLookback: false };
  await act(async () => { render(<MemorySettings source={source(true, () => {}, { enabled: true, billingSkipped: skipped })} t={t} />); });
  expect(screen.getByText(/settings\.memory\.status\.billingSkipped/).textContent).not.toMatch(/billingSkippedOld/);
  cleanup();
  await act(async () => { render(<MemorySettings source={source(true, () => {}, { enabled: true, billingSkipped: { ...skipped, nearLookback: true } })} t={t} />); });
  expect(screen.getByText(/settings\.memory\.status\.billingSkipped/).textContent).toMatch(/billingSkippedOld/);
});

test('no skipped line when nothing is refused, or when the nightly organizing is off', async () => {
  await act(async () => { render(<MemorySettings source={source(true, () => {}, { enabled: true, billingSkipped: null })} t={t} />); });
  expect(screen.queryByText(/billingSkipped/)).toBeNull();
  cleanup();
  const skipped = { count: 1, personal: 1, org: 0, codes: ['pc_not_in_workspace'], since: 1, nearLookback: true };
  await act(async () => { render(<MemorySettings source={source(true, () => {}, { enabled: false, billingSkipped: skipped })} t={t} />); });
  expect(screen.queryByText(/billingSkipped/)).toBeNull();
});
