// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { useExchangedWith, useExchangeMotion, useShownMotion, useShownMotionOf } from '../../web/ui/components/useShownMotion';
import { ShownButton } from '../../web/ui/components/Shown';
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

function Against({ others, showOthers }: { others: HTMLElement[]; showOthers: boolean }) {
  const own = useExchangedWith<HTMLDivElement>(others, showOthers);
  return <div ref={own} data-testid="own">own</div>;
}

test('elements React does not render take turns with the element, and come back when it unmounts', () => {
  const pre = document.createElement('pre');
  document.body.append(pre);
  const { getByTestId, unmount } = render(<Against others={[pre]} showOthers={false} />);
  expect(getByTestId('own').hidden).toBe(false);
  expect(pre.hidden).toBe(true);
  expect(animations).toHaveLength(0);
  unmount();
  expect(pre.hidden).toBe(false);
  pre.remove();
});

test('a shown button forwards its ref and starts from the given state', () => {
  const seen: (HTMLButtonElement | null)[] = [];
  const { getByRole, rerender } = render(<ShownButton shown={false} ref={node => { seen.push(node); }}>go</ShownButton>);
  expect(getByRole('button', { hidden: true }).hidden).toBe(true);
  expect(seen[0]).toBe(getByRole('button', { hidden: true }));
  rerender(<ShownButton shown ref={node => { seen.push(node); }}>go</ShownButton>);
  expect(getByRole('button').hidden).toBe(false);
  expect(animations).toHaveLength(1);
});

test('unmounting mid-animation is safe', () => {
  const { rerender, unmount } = render(<Probe shown />);
  rerender(<Probe shown={false} />);
  unmount();
  expect(() => animations[0].finish()).not.toThrow();
});

function Own({ shown }: { shown: boolean }) {
  const mine = useRef<HTMLButtonElement>(null);
  useShownMotion(shown, { ref: mine });
  return <button ref={mine} data-testid="own" onClick={() => mine.current?.focus()}>go</button>;
}

test('a ref the component owns is the one that is shown and hidden', async () => {
  const { getByTestId, rerender } = render(<Own shown={false} />);
  expect(getByTestId('own').hidden).toBe(true);
  rerender(<Own shown />);
  expect(getByTestId('own').hidden).toBe(false);
  expect(animations).toHaveLength(1);
});

function Outside({ node, shown }: { node: HTMLElement; shown: boolean }) {
  useShownMotionOf(node, shown);
  return null;
}

test('an element made elsewhere starts from its state and then fades', async () => {
  const node = document.createElement('div');
  document.body.append(node);
  const { rerender, unmount } = render(<Outside node={node} shown={false} />);
  expect(node.hidden).toBe(true);
  expect(animations).toHaveLength(0);
  rerender(<Outside node={node} shown />);
  expect(node.hidden).toBe(false);
  expect(animations).toHaveLength(1);
  unmount();
  node.remove();
});

function Pair({ first }: { first: boolean }) {
  const [a, b] = useExchangeMotion<HTMLDivElement, HTMLDivElement>(first);
  return <><div ref={a} data-testid="a" /><div ref={b} data-testid="b" /></>;
}

test('two elements in one place never show together while one swaps for the other', async () => {
  const { getByTestId, rerender } = render(<Pair first />);
  expect(getByTestId('a').hidden).toBe(false);
  expect(getByTestId('b').hidden).toBe(true);
  expect(animations).toHaveLength(0);
  rerender(<Pair first={false} />);
  // the outgoing one fades first; the incoming one is still hidden
  expect(getByTestId('a').hidden).toBe(false);
  expect(getByTestId('b').hidden).toBe(true);
  expect(animations).toHaveLength(1);
  animations[0].finish();
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(getByTestId('a').hidden).toBe(true);
  expect(getByTestId('b').hidden).toBe(false);
  expect(animations).toHaveLength(2);
});

test('reduced motion swaps the pair at once', () => {
  setReducedMotion(true);
  const { getByTestId, rerender } = render(<Pair first />);
  rerender(<Pair first={false} />);
  expect(getByTestId('a').hidden).toBe(true);
  expect(getByTestId('b').hidden).toBe(false);
  expect(animations).toHaveLength(0);
});
