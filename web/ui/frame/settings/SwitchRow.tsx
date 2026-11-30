import { useRef } from 'react';
import type { ReactNode } from 'react';
import { Button } from '../../components/Button';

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
    <Button className="cx-sw" ref={control} role="switch" aria-checked={checked} aria-label={name}
      disabled={disabled} onClick={change} />
  </div>;
}
