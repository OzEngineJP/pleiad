import type { ComponentPropsWithRef } from 'react';
import { Button } from './Button';

export type SwitchProps = Omit<ComponentPropsWithRef<typeof Button>, 'role' | 'aria-checked'> & {
  checked: boolean;
};

export function Switch({ checked, className, ...props }: SwitchProps) {
  return <Button {...props} className={className ? `cx-sw ${className}` : 'cx-sw'} role="switch" aria-checked={checked} />;
}
