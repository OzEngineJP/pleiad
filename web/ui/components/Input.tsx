import { forwardRef, type ComponentPropsWithoutRef } from 'react';

export const Input = forwardRef<HTMLInputElement, ComponentPropsWithoutRef<'input'>>(
  (props, ref) => <input {...props} ref={ref} />,
);

export function TextArea(props: ComponentPropsWithoutRef<'textarea'>) {
  return <textarea {...props} />;
}
