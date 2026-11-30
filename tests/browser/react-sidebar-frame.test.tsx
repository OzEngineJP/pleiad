// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, test, vi } from 'vitest';
import { createSidebarViewport } from '../../web/ui/SidebarViewport';

afterEach(cleanup);

test('restores the list element, scroll position, and focus when a frame remounts', () => {
  const original = document.body.appendChild(document.createElement('aside'));
  const list = original.appendChild(document.createElement('div'));
  list.tabIndex = 0;
  let viewport!: ReturnType<typeof createSidebarViewport>;
  act(() => { viewport = createSidebarViewport(createRoot(document.createDocumentFragment()), list); });
  const attach = vi.fn();
  const detach = vi.fn();
  const List = viewport.section(attach, detach);
  const props = { path: ['conversation'], active: true, navigate: vi.fn(), closeList: vi.fn() };
  const frame = render(<List {...props} />);
  expect(frame.container.querySelector('.sidebar-frame-list')?.firstChild).toBe(list);
  expect(attach).toHaveBeenLastCalledWith(props);
  list.scrollTop = 720;
  list.focus();
  frame.unmount();
  expect(detach).toHaveBeenCalledTimes(1);
  expect(list.parentElement).toBe(original);
  expect(list.scrollTop).toBe(720);
  const reopened = render(<List {...props} />);
  expect(reopened.container.querySelector('.sidebar-frame-list')?.firstChild).toBe(list);
  expect(list.scrollTop).toBe(720);
  expect(document.activeElement).toBe(list);
  reopened.unmount();
  act(() => viewport.destroy());
  original.remove();
});
