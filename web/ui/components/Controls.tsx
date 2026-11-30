import type { ComponentPropsWithRef } from 'react';

export function Button({ type = 'button', ...props }: ComponentPropsWithRef<'button'>) {
  return <button type={type} {...props} />;
}

export function Input(props: ComponentPropsWithRef<'input'>) {
  return <input {...props} />;
}

export function TextArea(props: ComponentPropsWithRef<'textarea'>) {
  return <textarea {...props} />;
}
