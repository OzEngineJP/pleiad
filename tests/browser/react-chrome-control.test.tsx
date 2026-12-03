// @vitest-environment jsdom
import { act, createRef } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, test, vi } from 'vitest';
import { createChromeControlView } from '../../web/chrome-control.mjs';
import { createFrameSink } from '../../web/screencast-frame.mjs';
import { createBrowserViews } from '../../web/ui/side-tools/browserPresentation';
import { type ChromeSurfaceProps } from '../../web/ui/side-tools/ChromeSurface';

vi.mock('../../web/i18n.mjs', () => ({ t: (key: string) => key }));
vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
let view: ReturnType<typeof createChromeControlView> | undefined;
afterEach(() => {
  act(() => view?.dispose());
  view = undefined;
  vi.useRealTimers();
});

function mount(resume = vi.fn(async () => {}), onError = vi.fn()) {
  const views = createBrowserViews(createRoot);
  act(() => {
    view = createChromeControlView({ mountBanner: views.mountChromeControlBanner,
      mountRings: views.mountChromeTapRings, resume, onError });
    document.body.append(view.banner, view.overlay);
  });
  return view!;
}

test('the pause banner is only shown for the relevant conversation and retries after an error', async () => {
  let reject!: (error: Error) => void;
  const resume = vi.fn(() => new Promise<void>((_, fail) => { reject = fail; }));
  const onError = vi.fn();
  const { banner, apply } = mount(resume, onError);
  const button = banner.querySelector('button')!;
  expect(banner.hidden).toBe(true);
  act(() => apply({ state: 'paused' }, { banner: false }));
  expect(banner.hidden).toBe(true);
  act(() => apply({ state: 'paused', error: 'conceal-failed' }));
  expect(banner.hidden).toBe(false);
  expect(banner.getAttribute('role')).toBeNull();
  expect(banner.textContent).toContain('chromeControl.error.concealFailed');
  await act(async () => { button.click(); button.click(); });
  expect(resume).toHaveBeenCalledTimes(1);
  expect(button.disabled).toBe(true);
  const error = new Error('resume failed');
  await act(async () => reject(error));
  expect(onError).toHaveBeenCalledWith(error);
  expect(button.disabled).toBe(false);
  act(() => apply({ state: 'running' }));
  expect(banner.hidden).toBe(true);
});

test('tap rings keep their projected position and expire without replacing the overlay', () => {
  vi.useFakeTimers();
  const { overlay, ring } = mount();
  const host = document.createElement('div');
  const rippleRef = createRef<(x: number, y: number) => void>();
  const props: ChromeSurfaceProps = { translate: (key: string) => key, onOperate: async () => {}, rippleRef };
  const views = createBrowserViews(createRoot);
  let surface!: ReturnType<typeof views.mountChromeSurface>;
  act(() => { surface = views.mountChromeSurface(host, props); });
  try {
    host.querySelector('.cp-screen')!.append(overlay);
    const img = host.querySelector<HTMLImageElement>('.cp-frame')!;
    const onAck = vi.fn(), onMark = vi.fn();
    const sink = createFrameSink({ img, onAck, onMark });
    sink.push({ type: 'mark', seq: 3 });
    sink.push({ seq: 4, data: 'AQ==' });
    act(() => ring(300, -5, { width: 400, height: 20 }));
    act(() => rippleRef.current?.(12, 24));
    const ripple = host.querySelector<HTMLElement>('.b2-ripple')!;
    expect([ripple.style.left, ripple.style.top]).toEqual(['12px', '24px']);
    const first = overlay.querySelector<HTMLElement>('.cc-ring')!;
    expect([first.style.left, first.style.top]).toEqual(['75%', '0%']);
    expect(overlay.getAttribute('aria-hidden')).toBe('true');
    act(() => vi.advanceTimersByTime(300));
    act(() => ring(500, 25, { width: 400, height: 100 }));
    const second = overlay.lastElementChild;
    expect(overlay.firstElementChild).toBe(first);
    act(() => surface.update({ ...props, stale: true }));
    expect(host.querySelector('.cp-frame')).toBe(img);
    expect(host.querySelector('.b2-ripple')).toBe(ripple);
    expect(host.querySelector('.cc-overlay')).toBe(overlay);
    expect(img.getAttribute('src')).toBe('data:image/jpeg;base64,AQ==');
    expect(onMark).toHaveBeenCalledWith(3);
    expect(onAck).not.toHaveBeenCalled();
    img.dispatchEvent(new Event('load'));
    expect(onAck).toHaveBeenCalledWith(4);
    act(() => vi.advanceTimersByTime(400));
    expect(host.querySelector('.b2-ripple')).toBeNull();
    expect(overlay.firstElementChild).toBe(second);
    act(() => vi.advanceTimersByTime(300));
    expect(overlay.childElementCount).toBe(0);
  } finally {
    act(() => surface.dispose());
  }
});
