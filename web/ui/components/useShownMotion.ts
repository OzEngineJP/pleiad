import { useLayoutEffect, useRef, type RefObject } from 'react';
import { exchange, setShown } from '../../motion.mjs';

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
