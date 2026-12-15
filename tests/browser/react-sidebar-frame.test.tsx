// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, test, vi } from 'vitest';
import { createSidebarViewport } from '../../web/ui/SidebarViewport';

afterEach(cleanup);

test.each([5, 10, 40])('rechecks the scroll position after painting a list shortened to %i rows', count => {
  const list = document.createElement('div');
  const height = 400;
  let top = 0;
  Object.defineProperties(list, {
    offsetHeight: { value: height },
    clientHeight: { value: height },
    scrollTop: {
      get: () => top,
      set: (value: number) => { top = value; },
    },
  });
  let viewport!: ReturnType<typeof createSidebarViewport>;
  act(() => { viewport = createSidebarViewport(createRoot(document.createDocumentFragment()), list); });
  let visible: number[] = [];
  const replace = (length: number) => act(() => viewport.update({
    entries: Array.from({ length }, (_, index) => ({ key: length + '-' + index, size: 32 })),
    paint(items, total) {
      visible = items.map(item => item.index);
      // jsdom has no layout. Clamp only after placing the rows, without a scroll event.
      top = Math.min(top, Math.max(0, total - height));
      return [];
    },
  }));
  try {
    replace(60);
    list.scrollTop = 306;
    act(() => viewport.syncScroll(list.scrollTop));
    expect(visible[0]).toBe(3);
    expect(list.scrollTop).toBe(306);
    replace(count);
    if (count === 40) {
      expect(list.scrollTop).toBe(306);
      expect(visible[0]).toBe(3);
    } else {
      expect(list.scrollTop).toBe(0);
      expect(visible).toEqual(Array.from({ length: count }, (_, index) => index));
    }
  } finally {
    act(() => viewport.destroy());
  }
});

test('restores the list element, scroll position, and focus when a frame remounts', () => {
  const original = document.body.appendChild(document.createElement('aside'));
  const list = original.appendChild(document.createElement('div'));
  list.tabIndex = 0;
  let viewport!: ReturnType<typeof createSidebarViewport>;
  act(() => { viewport = createSidebarViewport(createRoot(document.createDocumentFragment()), list); });
  const detach = vi.fn();
  const connect = vi.fn(() => detach);
  const { chats: Chats, channels: Channels } = viewport.createLists(connect);
  const props = { path: ['conversation'], active: true, face: 'chats' as const, navigate: vi.fn(), closeList: vi.fn() };
  const frame = render(<Chats {...props} />);
  expect(frame.container.querySelector('.sidebar-frame-list')?.firstChild).toBe(list);
  expect(connect).toHaveBeenLastCalledWith('chats', props);
  list.scrollTop = 720;
  list.focus();
  frame.unmount();
  expect(detach).toHaveBeenCalledTimes(1);
  expect(list.parentElement).toBe(original);
  expect(list.scrollTop).toBe(720);
  const reopened = render(<Channels {...props} face="channels" />);
  expect(connect).toHaveBeenLastCalledWith('channels', { ...props, face: 'channels' });
  expect(reopened.container.querySelector('.sidebar-frame-list')?.firstChild).toBe(list);
  expect(list.scrollTop).toBe(720);
  expect(document.activeElement).toBe(list);
  reopened.unmount();
  act(() => viewport.destroy());
  original.remove();
});

test('keeps the list element in the same host when the face switches', () => {
  const original = document.body.appendChild(document.createElement('aside'));
  const list = original.appendChild(document.createElement('div'));
  let viewport!: ReturnType<typeof createSidebarViewport>;
  act(() => { viewport = createSidebarViewport(createRoot(document.createDocumentFragment()), list); });
  const connect = vi.fn(() => vi.fn());
  const { chats: Chats, channels: Channels } = viewport.createLists(connect);
  const props = { path: ['conversation'], active: true, face: 'chats' as const, navigate: vi.fn(), closeList: vi.fn() };
  const frame = render(<Chats {...props} />);
  const host = frame.container.querySelector('.sidebar-frame-list');
  expect(host?.firstChild).toBe(list);
  const append = vi.spyOn(host as Element, 'append');
  list.scrollTop = 480;
  frame.rerender(<Channels {...props} face="channels" />);
  expect(connect).toHaveBeenLastCalledWith('channels', expect.objectContaining({ face: 'channels' }));
  expect(frame.container.querySelector('.sidebar-frame-list')).toBe(host);
  expect(host?.firstChild).toBe(list);
  expect(append).not.toHaveBeenCalled();
  expect(list.scrollTop).toBe(480);
  frame.unmount();
  act(() => viewport.destroy());
  original.remove();
});
