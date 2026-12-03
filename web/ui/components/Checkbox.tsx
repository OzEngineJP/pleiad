import { useImperativeHandle, useLayoutEffect, useRef, type ComponentPropsWithRef } from 'react';
import '../../controls/checkbox.css';

type CheckboxProps = Omit<ComponentPropsWithRef<'input'>, 'type'> & {
  indeterminate?: boolean;
};

export function Checkbox({ ref, className, indeterminate = false, ...props }: CheckboxProps) {
  const input = useRef<HTMLInputElement>(null);
  useImperativeHandle(ref, () => input.current!, []);
  useLayoutEffect(() => {
    input.current!.indeterminate = indeterminate;
  });

  return <input {...props} ref={input} type="checkbox"
    className={className ? `ui-checkbox ${className}` : 'ui-checkbox'} />;
}
