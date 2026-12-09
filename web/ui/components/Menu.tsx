import { Fragment, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { isComposingKey } from '../../keyboard.mjs';
import { Button } from './Button';
import { Glyph } from './Glyph';
import { Input } from './Input';
import { Popover, type OverlayAnchor } from './Popover';
import { RunningMark } from './RunningMark';
import type { OverlayOpener } from './useOverlay';

type Content = ReactNode | Node;
type Action = { label: string; icon?: Content; disabled?: boolean; onClick?: () => void };
type Row = Action & {
  key?: string;
  danger?: boolean;
  checked?: boolean;
  radio?: boolean;
  pending?: boolean;
  keepOpen?: boolean;
  hint?: string | (() => Content);
  hintTitle?: string;
  note?: string;
  sub?: () => MenuItem[];
  action?: { label: string; sub: () => MenuItem[] };
};
export type MenuItem = Row | { sep: true } | { head: string; wrap?: boolean }
  | { tools: Action[] } | { input: { placeholder?: string; value?: string; onCommit: (value: string) => void } };
export type MenuTitle = ReactNode | { text: string; wrap?: boolean };
export type MenuLabels = { loading: string; input: string };

type Props = {
  label?: string;
  title?: MenuTitle;
  items: readonly MenuItem[];
  anchor: OverlayAnchor;
  onClose: () => void;
  opener?: OverlayOpener;
  container?: HTMLElement | null;
  labels?: MenuLabels;
};

function Decoration({ value }: { value: Content }) {
  const ref = useRef<HTMLSpanElement>(null);
  const node = typeof Node !== 'undefined' && value instanceof Node ? value : null;
  useLayoutEffect(() => {
    const slot = ref.current;
    if (!slot || !node) return;
    slot.append(node);
    return () => { if (node.parentNode === slot) slot.removeChild(node); };
  }, [node]);
  return node ? <span className="shared-menu-decoration" ref={ref} /> : <>{value as ReactNode}</>;
}

// An item's icon is a ReactNode, a DOM node, or the shared `<svg>` markup of web/icons.mjs.
function Icon({ value }: { value: Content }) {
  return <Decoration value={typeof value === 'string' && value.startsWith('<svg') ? <Glyph markup={value} /> : value} />;
}

export function Menu(props: Props) {
  return <MenuLevel {...props} onChoose={props.onClose} />;
}

type Submenu = { key: string | number; trigger: HTMLButtonElement; focusRequest: number };

function MenuLevel({ label, title, items, anchor, onClose, opener, container, onChoose, focusRequest,
  labels = { loading: '', input: 'Input' } }: Props & {
  onChoose: () => void;
  focusRequest?: number;
}) {
  const [submenu, setSubmenu] = useState<Submenu | null>(null);
  const first = useRef<HTMLElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const cancel = () => clearTimeout(timer.current);
  useEffect(() => () => clearTimeout(timer.current), []);
  const activeKey = (item: MenuItem, index: number) => 'key' in item ? item.key ?? index : index;
  const active = submenu && items.find((item, index) => activeKey(item, index) === submenu.key);
  const subItem = active && 'label' in active ? active : null;
  const childItems = subItem?.pending ? [{ label: '', pending: true }] : (subItem?.action?.sub ?? subItem?.sub)?.();
  const titleText = title && typeof title === 'object' && 'text' in title ? title.text : title as ReactNode;
  const wraps = title && typeof title === 'object' && 'wrap' in title && title.wrap;
  const focusTargets: (HTMLElement | null)[] = [];
  function focusRef(enabled: boolean) {
    if (!enabled) return undefined;
    const index = focusTargets.push(null) - 1;
    return (node: HTMLElement | null) => {
      focusTargets[index] = node;
      if (index === 0) first.current = node;
    };
  }
  function delay(action: () => void, duration: number) {
    cancel();
    timer.current = setTimeout(() => {
      if (!document.activeElement?.matches('input, textarea, [contenteditable]')) action();
    }, duration);
  }
  function keys(event: KeyboardEvent<HTMLDivElement>) {
    if (isComposingKey(event.nativeEvent) || event.target instanceof HTMLInputElement || event.defaultPrevented) return;
    if ((event.target as HTMLElement).closest('[role="menu"]') !== event.currentTarget) return;
    const target = event.target as HTMLElement;
    if (event.key === 'ArrowRight' && target.nextElementSibling instanceof HTMLElement && target.nextElementSibling.matches('.menu-action')) {
      event.preventDefault(); target.nextElementSibling.focus(); return;
    }
    if (event.key === 'ArrowLeft' && target.matches('.menu-action') && target.previousElementSibling instanceof HTMLElement) {
      event.preventDefault(); target.previousElementSibling.focus(); return;
    }
    if (event.key === 'ArrowLeft' && anchor.beside) { event.preventDefault(); onClose(); return; }
    if (!['Home', 'End', 'ArrowDown', 'ArrowUp'].includes(event.key)) return;
    event.preventDefault();
    const enabled = focusTargets.filter(node => node !== null);
    const at = enabled.indexOf(target.matches('.menu-action') ? target.previousElementSibling as HTMLElement : target);
    const last = enabled.length - 1;
    const positions: Record<string, number> = { Home: 0, End: last, ArrowDown: at === last ? 0 : at + 1, ArrowUp: at <= 0 ? last : at - 1 };
    enabled[positions[event.key]]?.focus();
  }
  function choose(item: Action & { keepOpen?: boolean }) {
    if (!item.keepOpen) onChoose();
    item.onClick?.();
  }
  function renderRow(item: Row, key: string | number) {
    const hasSubmenu = Boolean(item.action ?? item.sub);
    function openSubmenu(trigger: HTMLButtonElement, focus: boolean) {
      cancel();
      setSubmenu(current => ({ key, trigger, focusRequest: focus ? (current?.focusRequest ?? 0) + 1 : 0 }));
    }
    const triggerProps = {
      'aria-haspopup': 'menu' as const,
      'aria-expanded': submenu?.key === key,
      onPointerEnter: (event: React.PointerEvent<HTMLButtonElement>) => {
        const trigger = event.currentTarget;
        if (event.pointerType !== 'touch') delay(() => {
          setSubmenu(current => current?.key === key ? current : { key, trigger, focusRequest: 0 });
        }, 150);
      },
      onClick: (event: React.MouseEvent<HTMLButtonElement>) => openSubmenu(event.currentTarget,
        (event.nativeEvent as PointerEvent).pointerType !== 'touch'),
      onKeyDown: (event: React.KeyboardEvent<HTMLButtonElement>) => {
        if (event.key !== 'ArrowRight' || isComposingKey(event.nativeEvent)) return;
        event.preventDefault();
        openSubmenu(event.currentTarget, true);
      },
    };
    const row = <Button ref={focusRef(!item.disabled)} role={item.radio || item.checked !== undefined ? 'menuitemradio' : 'menuitem'}
      aria-checked={item.radio || item.checked !== undefined ? Boolean(item.checked) : undefined}
      aria-disabled={item.disabled || undefined} disabled={item.disabled} data-menu-key={item.key}
      className={`li${item.danger ? ' danger' : ''}${item.checked ? ' on' : ''}${item.note ? ' has-note' : ''}`}
      {...(hasSubmenu && !item.action ? triggerProps : { onClick: () => choose(item), onPointerEnter: () => delay(() => setSubmenu(null), 250) })}>
      <Icon value={item.icon} /><span className="lbl">{item.label}</span>
      {item.pending ? <span className="hint pending-label"><RunningMark />{labels.loading ? <span className="visually-hidden">{labels.loading}</span> : null}<span className="rm-skel" aria-hidden="true" /></span>
        : typeof item.hint === 'function' ? <Decoration value={item.hint()} /> : item.hint && <span className={item.hintTitle ? "hint shared-menu-path" : "hint"} title={item.hintTitle}>{item.hint}</span>}
      {item.note && <span className="note">{item.note}</span>}
      {hasSubmenu && !item.action && <span className="more">▸</span>}
    </Button>;
    return item.action ? <div key={key} className="menu-row" role="none">{row}
      <Button role="menuitem" className="menu-action" data-menu-key={item.key} aria-label={item.action.label} {...triggerProps}>⋮</Button>
    </div> : <Fragment key={key}>{row}</Fragment>;
  }
  useLayoutEffect(() => {
    if (focusRequest) first.current?.focus({ preventScroll: true });
  }, [focusRequest]);
  return <>
    <Popover role="menu" className={anchor.beside ? 'pop menu shared-menu-child' : 'pop menu'} label={label}
      anchor={anchor} opener={opener} onClose={onClose} container={container} initialFocus={first} focusOnOpen={focusRequest !== 0}
      onKeyDown={keys} onFocus={cancel} onPointerEnter={cancel} onPointerLeave={event => {
        if (!(event.relatedTarget instanceof Element) || !event.relatedTarget.closest('.pop.menu')) {
          delay(anchor.beside ? onClose : () => setSubmenu(null), 250);
        }
      }}>
      {titleText && <div className={wraps ? 'head wrap' : 'head'}>{titleText}</div>}
      {items.map((item, index) => {
        const key = activeKey(item, index);
        if ('sep' in item) return <div key={key} role="separator" className="sep" />;
        if ('head' in item) return <div key={key} className={item.wrap ? 'head wrap' : 'head'}>{item.head}</div>;
        if ('tools' in item) return <div key={key} className="tools" role="group">{item.tools.map(tool =>
          <Button key={tool.label} className="tool" role="menuitem" ref={focusRef(!tool.disabled)} aria-label={tool.label}
            title={tool.label} disabled={tool.disabled} onClick={() => choose(tool)} onPointerEnter={() => delay(() => setSubmenu(null), 250)}>
            <Icon value={tool.icon} />
          </Button>)}</div>;
        if ('input' in item) return <Input key={key} ref={focusRef(true)} className="field" placeholder={item.input.placeholder}
          defaultValue={item.input.value} aria-label={item.input.placeholder || (typeof titleText === 'string' ? titleText : labels.input)}
          onKeyDown={event => {
            if (event.key !== 'Enter' || isComposingKey(event.nativeEvent)) return;
            event.preventDefault();
            const value = event.currentTarget.value.trim();
            if (value) { onChoose(); item.input.onCommit(value); }
          }} />;
        return renderRow(item, key);
      })}
    </Popover>
    {submenu && childItems && <MenuLevel key={submenu.key} items={childItems} title={subItem?.action ? undefined : subItem?.label}
      anchor={{ x: 0, y: 0, beside: submenu.trigger }} opener={submenu.trigger} container={container}
      focusRequest={submenu.focusRequest} onClose={() => setSubmenu(null)} onChoose={onChoose} labels={labels} />}
  </>;
}
