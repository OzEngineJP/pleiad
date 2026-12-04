// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, expect, test, vi } from 'vitest';
import { Dialog, DialogClose } from '../../web/ui/components/Dialog';

vi.mock('../../web/i18n.mjs', () => ({ t: (key: string) => key }));

beforeAll(() => {
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value() { this.open = true; } });
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value() { this.open = false; } });
});
afterEach(cleanup);

test('the shared dialog adds no close or cancel button of its own', () => {
  render(<Dialog label="Confirm" onClose={() => {}}><p>Body</p></Dialog>);
  const dialog = screen.getByRole('dialog', { name: 'Confirm' });
  expect(dialog.querySelectorAll('button')).toHaveLength(0);
});

test('the only close control is an icon-only ✖ named by aria-label', () => {
  const onClose = vi.fn();
  render(<Dialog label="Confirm" onClose={onClose}><DialogClose onClose={onClose} /><button type="button">Run</button></Dialog>);
  const close = screen.getByRole('button', { name: 'dialog.close' });
  expect(close.textContent).toBe('');
  expect(close.querySelector('svg')).not.toBeNull();
  fireEvent.click(close);
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual(['', 'Run']);
});

test('Esc dismisses the dialog without a visible button', () => {
  const onClose = vi.fn();
  render(<Dialog label="Confirm" onClose={onClose}><p>Body</p></Dialog>);
  fireEvent(screen.getByRole('dialog', { name: 'Confirm' }), new Event('cancel', { cancelable: true }));
  expect(onClose).toHaveBeenCalledTimes(1);
});
