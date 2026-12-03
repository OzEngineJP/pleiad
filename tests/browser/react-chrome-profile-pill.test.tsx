// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { fireEvent, within } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { setupChromeProfilePill } from '../../web/chrome-profile-pill.mjs';
import { createBrowserViews } from '../../web/ui/side-tools/browserPresentation';

vi.mock('../../web/i18n.mjs', () => ({ t: (key: string) => key }));
vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

test('Chrome profile keeps its button and opens the menu while showing the busy reason', async () => {
  const slot = document.createElement('div');
  const work = { browser: 'chrome', dir: 'Profile 1', name: '仕事' };
  const profiles = [work, { browser: 'chrome', dir: 'Default', name: '個人' }];
  const showMenu = vi.fn();
  let session: string | null = 's1';
  let busy: string | null = null;
  let pill!: ReturnType<typeof setupChromeProfilePill>;
  act(() => {
    pill = setupChromeProfilePill({
      slot, mount: createBrowserViews(createRoot).mountChromeProfilePill, showMenu,
      getSessionId: () => session, getPrefs: () => ({ chromeProfileNotes: [{ ...work, note: '社内サイト用' }] }),
      operations: { listProfiles: async () => ({ profiles, current: work, busy }) },
    });
  });
  try {
    expect(within(slot).queryByRole('button')).toBeNull();
    await act(() => pill.refresh());
    const button = within(slot).getByRole('button', { name: '仕事 (社内サイト用)' });
    expect(button.getAttribute('aria-haspopup')).toBe('menu');
    expect(button.getAttribute('aria-expanded')).toBe('false');
    act(() => { fireEvent.click(button); });
    expect(button.getAttribute('aria-expanded')).toBe('true');
    act(() => { showMenu.mock.calls[0][4].onClose(); });
    expect(button.getAttribute('aria-expanded')).toBe('false');
    busy = 'operating';
    await act(() => pill.refresh());
    expect(within(slot).getByRole('button', { name: /仕事 .*chromeProfiles.busy.operating/ })).toBe(button);
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(button.getAttribute('data-busy')).toBe('operating');
    act(() => { fireEvent.click(button); });
    expect(showMenu.mock.calls[1][2][0].head).toBeTruthy();
    session = null;
    await act(() => pill.refresh());
    expect(within(slot).queryByRole('button')).toBeNull();
  } finally {
    act(() => pill.dispose());
  }
});
