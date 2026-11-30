import { forwardRef, type ComponentPropsWithoutRef } from 'react';

export const Input = forwardRef<HTMLInputElement, ComponentPropsWithoutRef<'input'>>(
  (props, ref) => <input {...props} ref={ref} />,
);

export const Textarea = forwardRef<HTMLTextAreaElement, ComponentPropsWithoutRef<'textarea'>>(
  (props, ref) => <textarea {...props} ref={ref} />,
);
