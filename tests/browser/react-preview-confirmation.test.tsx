// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { fireEvent, within } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { configurePreviewConfirmation, confirmedPreview, receivePreviewViolation, releaseConfirmedPreview } from '../../web/preview-confirm.mjs';
import { mountPreviewConfirmationNotice } from '../../web/ui/side-tools/filePresentation';

vi.mock('../../web/i18n.mjs', () => ({ t: (key: string, vars?: { count?: number }) => [key, vars?.count].filter(Boolean).join(' ') }));
vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

test('the preview warning shows the blocked count and permits HTTPS in that frame only', async () => {
  const host = document.createElement('div');
  const frames = [document.createElement('iframe'), document.createElement('iframe')];
  const openSettings = vi.fn();
  const restore = configurePreviewConfirmation({
    getPrefs: () => ({ confirmExternalLoads: true }), openSettings,
    mountNotice: (element: HTMLElement, props: Parameters<typeof mountPreviewConfirmationNotice>[2]) =>
      mountPreviewConfirmationNotice(createRoot, element, props),
  });
  document.body.append(host);
  for (const frame of frames) {
    frame.className = 'visualize-frame';
    host.append(frame);
    confirmedPreview(frame, (policy: { origins: string[] }) => policy.origins.join(','));
  }
  const send = (url: string) => receivePreviewViolation({ source: frames[0].contentWindow, data: { type: 'pleiad-preview-blocked', url } });
  try {
    act(() => { expect(send('http://example.test/image.png')).toBe(true); });
    const notice = within(host);
    expect(notice.getByRole('status').textContent).toBe('settings.browser.confirm.blocked 1');
    expect(notice.queryByRole('button', { name: 'settings.browser.confirm.load' })).toBeNull();
    act(() => { fireEvent.click(notice.getByRole('button', { name: 'settings.browser.confirm.settings' })); });
    expect(openSettings).toHaveBeenCalledTimes(1);
    act(() => { send('https://example.test/image.png'); });
    expect(notice.getByRole('status').textContent).toBe('settings.browser.confirm.blocked 2');
    await act(async () => { fireEvent.click(notice.getByRole('button', { name: 'settings.browser.confirm.load' })); });
    expect(notice.queryByRole('status')).toBeNull();
    expect(frames.map(frame => frame.srcdoc)).toEqual(['https://example.test', '']);
  } finally {
    await act(async () => { frames.forEach(releaseConfirmedPreview); });
    host.remove();
    restore();
  }
});
