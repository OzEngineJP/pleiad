import { useMemo, useRef, type ComponentPropsWithRef } from 'react';
import { Button } from './Button';
import { mergeRefs, useShownMotion, type ShownMotionOptions } from './useShownMotion';

type ShownProps = { shown: boolean } & Pick<ShownMotionOptions, 'kind'>;

/** An element that is kept mounted and faded in and out through the motion mouth (not a `hidden` prop). */
export function Shown({ as: Tag = 'div', shown, kind, ref, ...props }: { as?: 'div' | 'span' } & ShownProps & ComponentPropsWithRef<'div'>) {
  const own = useRef<HTMLElement>(null);
  useShownMotion<HTMLElement>(shown, { kind, ref: own });
  const merged = useMemo(() => mergeRefs<HTMLElement>(own, ref as never), [ref]);
  return <Tag {...props} ref={merged as never} />;
}

/** A `Button` that is faded in and out through the motion mouth instead of toggling `hidden`. */
export function ShownButton({ shown, kind, ref, ...props }: ShownProps & ComponentPropsWithRef<'button'>) {
  const own = useRef<HTMLButtonElement>(null);
  useShownMotion<HTMLButtonElement>(shown, { kind, ref: own });
  const merged = useMemo(() => mergeRefs<HTMLButtonElement>(own, ref), [ref]);
  return <Button {...props} ref={merged} />;
}
