// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { useShownMotion } from '../../web/ui/components/useShownMotion';
import { setReducedMotion, SWITCH_DEFAULTS } from '../../web/motion.mjs';

type FakeAnimation = {
  frames: Keyframe[];
  options: KeyframeAnimationOptions;
  finished: Promise<void>;
  finish: () => void;
  cancel: () => void;
  done: boolean;
  cancelled: boolean;
};

let animations: FakeAnimation[] = [];

function Probe({ shown, kind }: { shown: boolean; kind?: 'dur' | 'fast' }) {
  const ref = useShownMotion<HTMLDivElement>(shown, { kind });
  return <div ref={ref} data-testid="box">body</div>;
}

beforeEach(() => {
  animations = [];
  setReducedMotion(false);
  Object.defineProperty(Element.prototype, 'animate', {
    configurable: true,
    value(frames: Keyframe[], options: KeyframeAnimationOptions) {
      let resolve!: () => void;
      let reject!: (error: Error) => void;
      const finished = new Promise<void>((a, b) => { resolve = a; reject = b; });
      finished.catch(() => {});
      const animation: FakeAnimation = {
        frames, options, finished, done: false, cancelled: false,
        finish() { animation.done = true; resolve(); },
        cancel() { animation.cancelled = true; reject(new Error('cancelled')); },
      };
      animations.push(animation);
      return animation;
    },
  });
});

afterEach(() => {
  cleanup();
  delete (Element.prototype as { animate?: unknown }).animate;
  setReducedMotion(null);
});

test('the first render only sets the state', () => {
  const { getByTestId } = render(<Probe shown={false} />);
  expect(getByTestId('box').hidden).toBe(true);
  expect(animations).toHaveLength(0);
  cleanup();
  const shown = render(<Probe shown />);
  expect(shown.getByTestId('box').hidden).toBe(false);
  expect(animations).toHaveLength(0);
});

test('showing fades in and keeps the element available at once', () => {
  const { getByTestId, rerender } = render(<Probe shown={false} />);
  rerender(<Probe shown />);
  const box = getByTestId('box');
  expect(box.hidden).toBe(false);
  expect(animations).toHaveLength(1);
  expect(animations[0].frames[0].opacity).toBe(0);
  expect(animations[0].frames[1].opacity).toBe(1);
  expect(animations[0].options.duration).toBe(SWITCH_DEFAULTS.dur);
});

test('hiding fades out first and only then sets hidden', async () => {
  const { getByTestId, rerender } = render(<Probe shown />);
  rerender(<Probe shown={false} />);
  const box = getByTestId('box');
  expect(box.hidden).toBe(false);
  expect(animations[0].frames[1].opacity).toBe(0);
  animations[0].finish();
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(box.hidden).toBe(true);
});

test('a fast switch reads the short duration', () => {
  const { rerender } = render(<Probe shown={false} kind="fast" />);
  rerender(<Probe shown kind="fast" />);
  expect(animations[0].options.duration).toBe(SWITCH_DEFAULTS.fast);
});

test('reduced motion switches at once without an animation', () => {
  setReducedMotion(true);
  const { getByTestId, rerender } = render(<Probe shown />);
  rerender(<Probe shown={false} />);
  expect(getByTestId('box').hidden).toBe(true);
  expect(animations).toHaveLength(0);
});

test('unmounting mid-animation is safe', () => {
  const { rerender, unmount } = render(<Probe shown />);
  rerender(<Probe shown={false} />);
  unmount();
  expect(() => animations[0].finish()).not.toThrow();
});
