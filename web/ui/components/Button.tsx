import type { ComponentPropsWithoutRef } from 'react';

export function Button(props: ComponentPropsWithoutRef<'button'>) {
  return <button type="button" {...props} />;
}
