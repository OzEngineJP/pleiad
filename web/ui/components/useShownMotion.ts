import { useLayoutEffect, useRef, type Ref, type RefCallback, type RefObject } from 'react';
import { exchange, setShown, show } from '../../motion.mjs';

export type ShownMotionOptions<T extends HTMLElement = HTMLElement> = {
  kind?: 'dur' | 'fast';
  /** An element ref the component already owns (focus, key handling). The hook uses it instead of making its own. */
  ref?: RefObject<T | null>;
};

/**
 * Keeps an element mounted and lets the shared motion mouth (`web/motion.mjs`) animate it in
 * and out, instead of toggling the `hidden` attribute in JSX. Put the returned ref on the
 * element and drop its `hidden` prop. The first render only sets the state (nothing was visible
 * yet, so there is nothing to animate from). Later changes call `setShown`, which also honours
 * reduced motion and reverses from the current opacity when the state flips mid-animation.
 * The element must be rendered for as long as the component is (a sub-component per element
 * when it comes and goes), because the state is applied when `shown` changes, not when the ref attaches.
 */
export function useShownMotion<T extends HTMLElement = HTMLElement>(shown: boolean, { kind = 'dur', ref: own }: ShownMotionOptions<T> = {}) {
  const made = useRef<T>(null);
  const ref = own ?? made;
  const first = useRef(true);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    if (first.current) { first.current = false; node.hidden = !shown; return; }
    void setShown(node, shown, { kind });
  }, [ref, shown, kind]);
  return ref;
}

/** The same for an element React does not render (one made elsewhere and mounted into the tree). A new element starts from its state, without a motion. */
export function useShownMotionOf(node: HTMLElement | null, shown: boolean, { kind = 'dur' }: Pick<ShownMotionOptions, 'kind'> = {}) {
  const seen = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!node) return;
    if (seen.current !== node) { seen.current = node; node.hidden = !shown; return; }
    void setShown(node, shown, { kind });
  }, [node, shown, kind]);
}

/**
 * Two elements that take the same place, one at a time: the first is shown while `showFirst`.
 * A change fades the outgoing one before the incoming one appears, so they never share the
 * place (`exchange`). Put the returned refs on the two elements and drop their `hidden` props.
 */
export function useExchangeMotion<A extends HTMLElement = HTMLElement, B extends HTMLElement = HTMLElement>(showFirst: boolean, { kind = 'fast' }: Pick<ShownMotionOptions, 'kind'> = {}) {
  const first = useRef<A>(null);
  const second = useRef<B>(null);
  const started = useRef(false);
  useLayoutEffect(() => {
    const a = first.current, b = second.current;
    if (!a || !b) return;
    if (!started.current) { started.current = true; a.hidden = !showFirst; b.hidden = showFirst; return; }
    void (showFirst ? exchange(b, a, { kind }) : exchange(a, b, { kind }));
  }, [showFirst, kind]);
  return [first, second] as const;
}

/** Combines several refs (object or callback) into one callback ref. For a component that takes a ref from outside and also needs its own (`Shown`, `ShownButton`). */
export function mergeRefs<T>(...refs: (Ref<T> | undefined)[]): RefCallback<T> {
  return node => {
    const cleanups = refs.map(ref => {
      if (typeof ref === 'function') return ref(node);
      if (ref) ref.current = node;
      return undefined;
    });
    return () => refs.forEach((ref, index) => {
      const cleanup = cleanups[index];
      if (typeof cleanup === 'function') cleanup();
      else if (typeof ref === 'function') ref(null);
      else if (ref) ref.current = null;
    });
  };
}

/**
 * The returned ref's element and `others` (elements React does not render, e.g. owned by the page
 * this component is mounted into) take turns in the same place: `othersShown` picks who is visible,
 * and a change fades the old one out, then the new one in (`exchange`). The first run only sets the
 * state, as `useShownMotionOf` does. When the component unmounts `others` are shown again, which
 * also cancels a fade-out that was still running.
 */
export function useExchangedWith<T extends HTMLElement = HTMLElement>(
  others: readonly (HTMLElement | null | undefined)[], othersShown: boolean, { kind = 'fast' }: Pick<ShownMotionOptions, 'kind'> = {},
) {
  const ref = useRef<T>(null);
  const latest = useRef(others);
  latest.current = others;
  const started = useRef(false);
  useLayoutEffect(() => {
    const own = ref.current;
    const rest = latest.current.filter((node): node is HTMLElement => Boolean(node));
    if (!own) return;
    if (!started.current) { started.current = true; own.hidden = othersShown; for (const node of rest) node.hidden = !othersShown; return; }
    void (othersShown ? exchange(own, rest, { kind }) : exchange(rest, own, { kind }));
  }, [othersShown, kind]);
  useLayoutEffect(() => () => {
    for (const node of latest.current) if (node) void show(node, { kind: 'fast' });
  }, []);
  return ref;
}
