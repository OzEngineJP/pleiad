import { useId, useRef, type ComponentProps, type KeyboardEvent, type ReactNode, type Ref } from 'react';
import { Button } from './Button';

export function TabList(props: Omit<ComponentProps<'div'>, 'role'>) {
  return <div {...props} role="tablist" />;
}

// ボタンでない中身（閉じるボタンなど）を持つタブ。role だけをここで固定する。
export function Tab(props: Omit<ComponentProps<'div'>, 'role'>) {
  return <div {...props} role="tab" />;
}

export function TabPanel({ as: Tag = 'div', ...props }: Omit<ComponentProps<'div'>, 'role'> & { as?: 'div' | 'section' }) {
  return <Tag {...props} role="tabpanel" />;
}

type Props = {
  label: string;
  items: readonly { id: string; label: ReactNode; disabled?: boolean; title?: string; accessory?: ReactNode }[];
  selected: string;
  onSelect: (id: string) => void;
  className?: string;
  tabClassName?: string;
  panelId?: string;
  pinned?: { rowClassName: string; stripClassName: string };
  onRemove?: (id: string) => void;
  activeTabRef?: (node: HTMLButtonElement | null) => void;
  stripRef?: Ref<HTMLDivElement>;
  children?: ReactNode;
};

export function Tabs({ label, items, selected, onSelect, className, tabClassName, panelId, pinned, onRemove, activeTabRef, stripRef, children }: Props) {
  const prefix = useId();
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const active = items.find(item => item.id === selected && !item.disabled) ?? items.find(item => !item.disabled);
  const tabId = (id: string) => `${panelId ?? prefix}-tab-${id}`;
  function move(event: KeyboardEvent<HTMLButtonElement>, id: string) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Delete' && onRemove) { event.preventDefault(); onRemove(id); return; }
    const enabled = items.filter(item => !item.disabled);
    const last = enabled.length - 1;
    const index = enabled.findIndex(item => item.id === id);
    const positions: Record<string, number> = {
      ArrowRight: index === last ? 0 : index + 1, ArrowLeft: index === 0 ? last : index - 1,
      Home: 0, End: last,
    };
    const next = enabled[positions[event.key]];
    if (!next) return;
    event.preventDefault();
    onSelect(next.id);
    buttons.current.get(next.id)?.focus();
  }
  const tabs = items.map(item => {
    const button = <Button key={item.id} id={tabId(item.id)} role="tab" className={tabClassName}
      title={item.title} data-tab-key={item.id}
      ref={node => {
        if (node) buttons.current.set(item.id, node); else buttons.current.delete(item.id);
        if (item === active) activeTabRef?.(node);
      }}
      aria-selected={item === active} aria-controls={panelId ?? `${prefix}-panel`} tabIndex={item === active ? 0 : -1}
      disabled={item.disabled} onKeyDown={event => move(event, item.id)}
      onClick={() => onSelect(item.id)}>{item.label}</Button>;
    return pinned ? <div key={item.id} role="presentation" className={pinned.rowClassName} data-selected={item === active}>
      {button}{item.accessory}</div> : button;
  });
  return <>
    <TabList aria-label={label} className={`shared-tablist ${className ?? ''}`}>
      {pinned ? <>{tabs[0]}<div role="presentation" className={pinned.stripClassName} ref={stripRef}>{tabs.slice(1)}</div></> : tabs}
    </TabList>
    {!panelId && <TabPanel id={`${prefix}-panel`} aria-labelledby={active && tabId(active.id)} tabIndex={0}>{children}</TabPanel>}
  </>;
}
