import { useLayoutEffect, useRef } from 'react';
import { setShown } from '../../motion.mjs';

export type ShownMotionOptions = { kind?: 'dur' | 'fast' };

/**
 * Keeps an element mounted and lets the shared motion mouth (`web/motion.mjs`) animate it in
 * and out, instead of toggling the `hidden` attribute in JSX. Put the returned ref on the
 * element and drop its `hidden` prop. The first render only sets the state (nothing was visible
 * yet, so there is nothing to animate from). Later changes call `setShown`, which also honours
 * reduced motion and reverses from the current opacity when the state flips mid-animation.
 */
export function useShownMotion<T extends HTMLElement = HTMLElement>(shown: boolean, { kind = 'dur' }: ShownMotionOptions = {}) {
  const ref = useRef<T>(null);
  const first = useRef(true);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    if (first.current) { first.current = false; node.hidden = !shown; return; }
    void setShown(node, shown, { kind });
  }, [shown, kind]);
  return ref;
}
