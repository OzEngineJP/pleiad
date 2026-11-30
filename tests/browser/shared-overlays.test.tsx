// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { act } from '@testing-library/react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, test } from 'vitest';
import { useState } from 'react';
import { Menu } from '../../web/ui/components/Menu';
import { Popover } from '../../web/ui/components/Popover';
import { createMenuPresentation } from '../../web/ui/components/MessageOverlays';
import { copyIcon, replyIcon, REPLY_PATH } from '../../web/icons.mjs';

afterEach(cleanup);

test.each(['escape', 'outside'])('only the front surface closes on %s and restores focus', gesture => {
  function Example() {
    const [parent, setParent] = useState(false);
    const [child, setChild] = useState(false);
    return <>
      <button onClick={() => setParent(true)}>Parent opener</button>
      {parent && <Popover label="Parent" anchor={{ x: 0, y: 0 }} onClose={() => setParent(false)}>
        <button onClick={() => setChild(true)}>Child opener</button>
        {child && <Menu label="Child" anchor={{ x: 0, y: 0 }} onClose={() => setChild(false)}
          items={[{ label: 'Action' }]} />}
      </Popover>}
    </>;
  }
  render(<Example />);
  function open(name: string) {
    const opener = screen.getByRole('button', { name });
    opener.focus();
    fireEvent.click(opener);
    return opener;
  }
  const parent = open('Parent opener');
  const child = open('Child opener');
  expect(document.activeElement).toBe(screen.getByRole('menuitem'));
  function dismiss() {
    if (gesture === 'escape') fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    else {
      fireEvent.pointerDown(document.body);
      fireEvent.pointerUp(document.body);
      fireEvent.click(document.body);
    }
  }
  dismiss();
  expect(screen.queryByRole('menu')).toBeNull();
  expect(document.activeElement).toBe(child);
  dismiss();
  expect(screen.queryByRole('region')).toBeNull();
  expect(document.activeElement).toBe(parent);
});

const menuRoot = () => createRoot(document.createDocumentFragment());
const opened: ReturnType<typeof createMenuPresentation>[] = [];
afterEach(() => { act(() => { opened.splice(0).forEach(menu => menu.close()); }); });
function presentation() {
  const menu = createMenuPresentation(menuRoot);
  opened.push(menu);
  return menu;
}
// A real press is pointerdown, pointerup, then click; a dismissed press swallows that click.
function press(target: Element) {
  fireEvent.pointerDown(target);
  fireEvent.pointerUp(target);
  fireEvent.click(target);
}

test('a menu draws the shared icon of each item, and of the tool buttons, in the icon slot', () => {
  render(<Menu anchor={{ x: 0, y: 0 }} onClose={() => {}} items={[
    { label: 'Reply', icon: replyIcon },
    { label: 'Plain' },
    { tools: [{ label: 'Copy tool', icon: copyIcon }] },
  ]} />);
  const drawn = screen.getByRole('menuitem', { name: 'Reply' }).querySelector('svg.i');
  expect(drawn?.getAttribute('viewBox')).toBe('0 0 24 24');
  expect(drawn?.querySelector('path')?.getAttribute('d')).toBe(REPLY_PATH);
  expect(screen.getByRole('menuitem', { name: 'Reply' }).textContent).toBe('Reply');
  expect(screen.getByRole('menuitem', { name: 'Plain' }).querySelector('svg')).toBeNull();
  expect(screen.getByRole('menuitem', { name: 'Copy tool' }).querySelectorAll('svg.i path')).toHaveLength(2);
});

function post() {
  render(<div data-testid="post" tabIndex={-1}><p>Message text</p><button>Inner button</button></div>);
  const element = screen.getByTestId('post');
  element.focus();
  return element;
}
const rows = [{ label: 'Reply', icon: replyIcon }];

test('a menu opened from a focused container closes when the container is pressed outside the menu', () => {
  const container = post();
  const menu = presentation();
  act(() => { menu.open(10, 10, rows); });
  expect(screen.getByRole('menu')).toBeTruthy();
  press(screen.getByText('Message text'));
  expect(screen.queryByRole('menu')).toBeNull();
  expect(document.activeElement).toBe(container);
});

test.each([
  ['the page body', () => document.body],
  ['an unrelated control', () => screen.getByRole('button', { name: 'Outside control' })],
])('a menu opened without an opener closes on a press on %s', (_, target) => {
  render(<button>Outside control</button>);
  post();
  const menu = presentation();
  act(() => { menu.open(10, 10, rows); });
  press(target());
  expect(screen.queryByRole('menu')).toBeNull();
});

test('a menu closes on Escape and gives focus back to the element that had it', () => {
  const container = post();
  const menu = presentation();
  act(() => { menu.open(10, 10, rows); });
  expect(screen.getByRole('menu')).toBeTruthy();
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  expect(screen.queryByRole('menu')).toBeNull();
  expect(document.activeElement).toBe(container);
});

test('pressing inside the menu or on the named opener does not dismiss it', () => {
  render(<button>Named opener</button>);
  const opener = screen.getByRole('button', { name: 'Named opener' });
  const menu = presentation();
  act(() => { menu.open(10, 10, rows, undefined, { opener }); });
  press(opener);
  expect(screen.getByRole('menu')).toBeTruthy();
  fireEvent.pointerDown(screen.getByRole('menuitem', { name: 'Reply' }));
  expect(screen.getByRole('menu')).toBeTruthy();
  press(document.body);
  expect(screen.queryByRole('menu')).toBeNull();
});

test('a container named as the opener gets focus back but does not keep the menu open when pressed', () => {
  const container = post();
  const menu = presentation();
  // The sidebar names the focused row (or the whole list) as the opener so focus can return to it.
  act(() => { menu.open(10, 10, rows, undefined, { opener: () => container }); });
  expect(screen.getByRole('menu')).toBeTruthy();
  press(screen.getByText('Message text'));
  expect(screen.queryByRole('menu')).toBeNull();
  expect(document.activeElement).toBe(container);
});

test('menu actions preserve an open child across a rename and return focus to the current opener', async () => {
  render(<><button>Original opener</button><button>Current opener</button></>);
  const original = screen.getByRole('button', { name: 'Original opener' });
  const current = screen.getByRole('button', { name: 'Current opener' });
  let opener = original;
  let moves = 0;
  const menu = createMenuPresentation(() => createRoot(document.createDocumentFragment()));
  let update: ReturnType<typeof menu.open>;
  const rows = () => [{ label: 'Disabled', disabled: true }, {
    key: 'section', label: `Section ${moves}`, action: { label: `Actions ${moves}`, sub: () => [{
      label: 'Move', keepOpen: true, onClick: () => { moves++; opener = current; update(rows()); },
    }] },
  }, { label: 'End' }];
  act(() => { update = menu.open(20, 30, rows(), undefined, { opener: () => opener }); });
  const section = screen.getByRole('menuitem', { name: 'Section 0' });
  expect(document.activeElement).toBe(section);
  fireEvent.keyDown(section, { key: 'End' });
  expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'End' }));
  fireEvent.keyDown(document.activeElement!, { key: 'Home' });
  fireEvent.keyDown(section, { key: 'ArrowRight' });
  expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Actions 0' }));
  await act(async () => { fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' }); });
  const move = screen.getByRole('menuitem', { name: 'Move' });
  expect(document.activeElement).toBe(move);
  fireEvent.click(move);
  fireEvent.click(move);
  expect(screen.getByRole('menuitem', { name: 'Actions 2' }).getAttribute('aria-expanded')).toBe('true');
  expect(document.activeElement).toBe(move);
  fireEvent.keyDown(move, { key: 'Escape' });
  expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Actions 2' }));
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  expect(document.activeElement).toBe(current);
});
