// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, expect, test, vi } from 'vitest';
import { Dialog, DialogClose } from '../../web/ui/components/Dialog';
import { openDialog } from '../../web/motion.mjs';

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

type FakeAnimation = {
  frames: Keyframe[];
  options: KeyframeAnimationOptions;
  finished: Promise<void>;
  finish: () => void;
  cancel: () => void;
};

let animations: FakeAnimation[] = [];

function installAnimate() {
  animations = [];
  Object.defineProperty(Element.prototype, 'animate', {
    configurable: true,
    value(frames: Keyframe[], options: KeyframeAnimationOptions) {
      let settle!: () => void;
      const finished = new Promise<void>(resolve => { settle = resolve; });
      const animation: FakeAnimation = { frames, options, finished, finish: settle, cancel: settle };
      animations.push(animation);
      return animation;
    },
  });
}

afterEach(() => {
  delete (Element.prototype as { animate?: unknown }).animate;
  animations = [];
});

test('with motion, opening fades the dialog in through the mouth', () => {
  installAnimate();
  render(<Dialog label="Confirm" onClose={() => {}}><p>Body</p></Dialog>);
  expect(animations.length).toBeGreaterThanOrEqual(2);
  const fade = animations[animations.length - 1];
  expect(fade.frames[0].opacity).toBe(0);
  expect(fade.frames[1].opacity).toBe(1);
});

test('with motion, a dismiss plays the close first and calls onClose when it ends', async () => {
  installAnimate();
  const onClose = vi.fn();
  render(<Dialog label="Confirm" onClose={onClose}><p>Body</p></Dialog>);
  fireEvent(screen.getByRole('dialog', { name: 'Confirm' }), new Event('cancel', { cancelable: true }));
  expect(onClose).not.toHaveBeenCalled();
  animations[animations.length - 1].finish();
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(onClose).toHaveBeenCalledTimes(1);
});

test('with motion, reopening mid-close reverses instead of jumping closed', async () => {
  installAnimate();
  const onClose = vi.fn();
  render(<Dialog label="Confirm" onClose={onClose}><p>Body</p></Dialog>);
  const dialog = screen.getByRole('dialog', { name: 'Confirm' }) as HTMLDialogElement;
  fireEvent(dialog, new Event('cancel', { cancelable: true }));
  const closing = animations[animations.length - 1];
  void openDialog(dialog);
  expect(dialog.open).toBe(true);
  closing.finish();
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(onClose).not.toHaveBeenCalled();
});

test('with motion, unmounting mid-close neither calls onClose nor throws', async () => {
  installAnimate();
  const onClose = vi.fn();
  const { unmount } = render(<Dialog label="Confirm" onClose={onClose}><p>Body</p></Dialog>);
  fireEvent(screen.getByRole('dialog', { name: 'Confirm' }), new Event('cancel', { cancelable: true }));
  const closing = animations[animations.length - 1];
  unmount();
  expect(() => closing.finish()).not.toThrow();
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(onClose).not.toHaveBeenCalled();
});
