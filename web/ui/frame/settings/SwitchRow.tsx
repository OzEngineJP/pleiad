import { useRef } from 'react';
import type { ComponentProps, ReactNode } from 'react';
import { Button } from '../../components/Button';

export function Switch({ checked, ...props }: Omit<ComponentProps<typeof Button>, 'role' | 'aria-checked'> & { checked: boolean }) {
  return <Button className="cx-sw" {...props} role="switch" aria-checked={checked} />;
}

export function SwitchRow({ label, description, name = label, checked, disabled, change, status }: {
  label: string;
  description?: string;
  name?: string;
  checked: boolean;
  disabled: boolean;
  change: () => void;
  status?: ReactNode;
}) {
  const control = useRef<HTMLButtonElement>(null);
  return <div className="nf-row" onClick={event => {
    if (!control.current?.contains(event.target as Node)) control.current?.click();
  }}>
    <div className="nf-info"><span className="nf-label">{label}</span>{description && <small>{description}</small>}</div>
    {status}
    <Switch ref={control} checked={checked} aria-label={name}
      disabled={disabled} onClick={change} />
  </div>;
}
