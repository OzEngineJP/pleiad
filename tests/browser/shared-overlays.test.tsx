// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import { useState } from 'react';
import { Menu } from '../../web/ui/components/Menu';
import { Popover } from '../../web/ui/components/Popover';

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
  const dismiss = () => gesture === 'escape' ? fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    : fireEvent.pointerDown(document.body);
  dismiss();
  expect(screen.queryByRole('menu')).toBeNull();
  expect(document.activeElement).toBe(child);
  dismiss();
  expect(screen.queryByRole('region')).toBeNull();
  expect(document.activeElement).toBe(parent);
});
