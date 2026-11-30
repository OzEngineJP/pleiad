import { useRef, type KeyboardEvent, type ReactNode } from 'react';
import { Button } from './Button';
import { Popover, type OverlayAnchor } from './Popover';
import type { OverlayOpener } from './useOverlay';

export type MenuItem = { sep: true } | {
  key?: string;
  label: string;
  icon?: ReactNode;
  disabled?: boolean;
  danger?: boolean;
  checked?: boolean;
  keepOpen?: boolean;
  onClick?: () => void;
};

type Props = {
  label?: string;
  title?: ReactNode;
  items: readonly MenuItem[];
  anchor: OverlayAnchor;
  onClose: () => void;
  opener?: OverlayOpener;
  container?: HTMLElement | null;
};

export function Menu({ label, title, items, anchor, onClose, opener, container }: Props) {
  const rows = useRef(new Map<number, HTMLButtonElement>());
  const first = useRef<HTMLButtonElement>(null);
  const firstIndex = items.findIndex(item => !('sep' in item) && !item.disabled);
  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    const enabled = [...rows.current.entries()].sort(([a], [b]) => a - b)
      .map(([, row]) => row).filter(row => !row.disabled);
    const at = enabled.indexOf(event.target as HTMLButtonElement);
    const last = enabled.length - 1;
    const destinations: Record<string, number> = {
      Home: 0, End: last, ArrowDown: at === last ? 0 : at + 1,
      ArrowUp: at <= 0 ? last : at - 1,
    };
    if (!(event.key in destinations) || event.nativeEvent.isComposing) return;
    event.preventDefault();
    enabled[destinations[event.key]]?.focus();
  }
  return <Popover role="menu" className="pop menu" label={label} anchor={anchor} opener={opener}
    onClose={onClose} container={container} initialFocus={first} onKeyDown={navigate}>
    {title && <div className="head">{title}</div>}
    {items.map((item, index) => 'sep' in item ? <div key={index} role="separator" className="sep" />
      : <Button key={item.key ?? index} ref={node => {
        if (node) rows.current.set(index, node); else rows.current.delete(index);
        if (index === firstIndex) first.current = node;
      }} role={item.checked === undefined ? 'menuitem' : 'menuitemradio'} aria-checked={item.checked}
        disabled={item.disabled} className={`li${item.danger ? ' danger' : ''}${item.checked ? ' on' : ''}`}
        onClick={() => { if (!item.keepOpen) onClose(); item.onClick?.(); }}>
        {item.icon}<span className="lbl">{item.label}</span>
      </Button>)}
  </Popover>;
}
