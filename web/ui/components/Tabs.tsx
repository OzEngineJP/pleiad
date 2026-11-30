import { useId, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { Button } from './Button';

type Props = {
  label: string;
  items: readonly { id: string; label: ReactNode; disabled?: boolean }[];
  selected: string;
  onSelect: (id: string) => void;
  className?: string;
  tabClassName?: string;
  children: ReactNode;
};

export function Tabs({ label, items, selected, onSelect, className, tabClassName, children }: Props) {
  const prefix = useId();
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const active = items.find(item => item.id === selected && !item.disabled) ?? items.find(item => !item.disabled);
  const tabId = (id: string) => `${prefix}-tab-${id}`;
  function move(event: KeyboardEvent<HTMLButtonElement>, id: string) {
    const enabled = items.filter(item => !item.disabled);
    const last = enabled.length - 1;
    const index = enabled.findIndex(item => item.id === id);
    const positions: Record<string, number> = {
      ArrowRight: index === last ? 0 : index + 1, ArrowLeft: index === 0 ? last : index - 1,
      Home: 0, End: last,
    };
    const next = enabled[positions[event.key]];
    if (!next || event.nativeEvent.isComposing) return;
    event.preventDefault();
    onSelect(next.id);
    buttons.current.get(next.id)?.focus();
  }
  return <>
    <div role="tablist" aria-label={label} className={`shared-tablist ${className ?? ''}`}>
      {items.map(item => <Button key={item.id} id={tabId(item.id)} role="tab" className={tabClassName}
        ref={node => { if (node) buttons.current.set(item.id, node); else buttons.current.delete(item.id); }}
        aria-selected={item === active} aria-controls={`${prefix}-panel`} tabIndex={item === active ? 0 : -1}
        disabled={item.disabled} onKeyDown={event => move(event, item.id)}
        onClick={() => onSelect(item.id)}>{item.label}</Button>)}
    </div>
    <div id={`${prefix}-panel`} role="tabpanel" aria-labelledby={active && tabId(active.id)} tabIndex={0}>{children}</div>
  </>;
}
