import type { ComponentPropsWithRef } from 'react';

export function Input(props: ComponentPropsWithRef<'input'>) {
  return <input {...props} />;
}

export function Textarea(props: ComponentPropsWithRef<'textarea'>) {
  return <textarea {...props} />;
}
