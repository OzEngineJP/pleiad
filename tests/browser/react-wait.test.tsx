// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { DelayedWait } from '../../web/ui/components/DelayedWait';

afterEach(() => { cleanup(); vi.useRealTimers(); });

test('shows at 150 ms and clears the old target timer', () => {
  vi.useFakeTimers();
  const { rerender, unmount } = render(<DelayedWait key="first" label="Loading">First</DelayedWait>);
  act(() => vi.advanceTimersByTime(149));
  expect(screen.queryByRole('status')).toBeNull();
  rerender(<DelayedWait key="second" label="Loading">Second</DelayedWait>);
  act(() => vi.advanceTimersByTime(149));
  expect(screen.queryByRole('status')).toBeNull();
  act(() => vi.advanceTimersByTime(1));
  expect(screen.getByRole('status').textContent).toBe('Second');
  unmount();
  expect(screen.queryByRole('status')).toBeNull();
  expect(vi.getTimerCount()).toBe(0);
});
