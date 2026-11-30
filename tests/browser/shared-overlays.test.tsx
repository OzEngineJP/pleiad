// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { act } from '@testing-library/react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, test } from 'vitest';
import { useState } from 'react';
import { Menu } from '../../web/ui/components/Menu';
import { Popover } from '../../web/ui/components/Popover';
import { createMenuPresentation } from '../../web/ui/components/MessageOverlays';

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
