import type { ComponentPropsWithRef } from 'react';

export function Input(props: ComponentPropsWithRef<'input'>) {
  return <input {...props} />;
}

export function Radio(props: Omit<ComponentPropsWithRef<'input'>, 'type'>) {
  return <Input {...props} type="radio" />;
}

export function Textarea(props: ComponentPropsWithRef<'textarea'>) {
  return <textarea {...props} />;
}

// 標準の <select> の動きのまま、開いた一覧を独自のプルダウン（.clist）と同じ面にする（web/style.css の .ui-select）。
export function Select({ className, ...props }: ComponentPropsWithRef<'select'>) {
  return <select {...props} className={className ? `ui-select ${className}` : 'ui-select'} />;
}
