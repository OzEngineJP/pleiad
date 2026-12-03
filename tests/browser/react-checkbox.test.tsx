// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createRef, useState } from 'react';
import { afterEach, expect, test } from 'vitest';
import { Checkbox } from '../../web/ui/components/Checkbox';

afterEach(cleanup);

test('forwards the native input, accessible name, description and mixed state', () => {
  const ref = createRef<HTMLInputElement>();
  function Example({ mixed }: { mixed: boolean }) {
    return <>
    <label htmlFor="choice">Enable sharing</label>
    <Checkbox id="choice" ref={ref} aria-describedby="reason" checked disabled indeterminate={mixed} />
    <p id="reason">Managed by your organization</p>
    </>;
  }
  const view = render(<Example mixed />);
  const input = screen.getByRole<HTMLInputElement>('checkbox', {
    name: 'Enable sharing', description: 'Managed by your organization',
  });
  expect(input).toBe(ref.current);
  expect(input.disabled).toBe(true);
  expect(input.indeterminate).toBe(true);
  expect(input.hasAttribute('aria-checked')).toBe(false);
  view.rerender(<Example mixed={false} />);
  expect(ref.current).toBe(input);
  expect(input.indeterminate).toBe(false);
});

test('label activation updates a controlled value and native form submission', () => {
  const form = createRef<HTMLFormElement>();
  function Example() {
    const [checked, setChecked] = useState(false);
    return <form ref={form}>
      <label className="ui-checkbox-label">
        <Checkbox name="share" value="yes" checked={checked} onChange={event => setChecked(event.target.checked)} />
        Share this page
      </label>
    </form>;
  }
  render(<Example />);
  expect(new FormData(form.current!).has('share')).toBe(false);
  fireEvent.click(screen.getByText('Share this page'));
  expect(new FormData(form.current!).get('share')).toBe('yes');
});
