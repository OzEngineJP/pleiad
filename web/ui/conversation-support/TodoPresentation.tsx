import { flushSync } from 'react-dom';
import type { SurfaceRoot as Root } from '../components/MessageOverlays';
import { useLayoutEffect, useRef } from 'react';
import { Button } from '../components/Button';
import { Input } from '../components/Input';
import { Tabs } from '../components/Tabs';

type TodoTab = { id: string; label: string; title: string; closeLabel?: string };

export function mountTodoTabs(root: Root, panel: HTMLElement, label: string,
  onSelect: (id: string) => void, onRemove: (id: string) => void) {
  let active: HTMLButtonElement | null = null;
  let strip: HTMLDivElement | null = null;
  return (items: TodoTab[], selected: string, focus: boolean) => {
    const previous = document.activeElement as HTMLElement | null;
    flushSync(() => root.render(<Tabs label={label} items={items.map(item => ({ ...item,
      accessory: item.closeLabel && <Button className="td-tab-close" title={item.closeLabel} aria-label={item.closeLabel}
        tabIndex={item.id === selected ? 0 : -1} onClick={() => onRemove(item.id)}>×</Button>,
    }))} selected={selected} onSelect={onSelect} onRemove={onRemove}
      activeTabRef={node => { active = node; }} stripRef={node => { strip = node; }} className="td-tabrail" tabClassName="td-tab-label" panelId={panel.id} pinned={{ rowClassName: 'td-tab', stripClassName: 'td-tabstrip' }} />));
    if (!active || !strip) return;
    panel.setAttribute('aria-labelledby', active.id);
    if (focus || (previous && !previous.isConnected)) active.focus({ preventScroll: true });
    const row = active.parentElement!;
    if (row.parentElement !== strip) return;
    const bounds = strip.getBoundingClientRect(), tab = row.getBoundingClientRect();
    if (tab.left < bounds.left) strip.scrollLeft -= Math.ceil(bounds.left - tab.left);
    else if (tab.right > bounds.right) strip.scrollLeft += Math.ceil(tab.right - bounds.right);
  };
}

export function mountTodoRename(root: Root, value: string, label: string, onFinish: (value: string | null) => void) {
  let input: HTMLInputElement;
  flushSync(() => root.render(<Input className="td-rename" autoComplete="off" aria-label={label} defaultValue={value}
    ref={node => { if (node) input = node; }} onBlur={event => onFinish(event.currentTarget.value)}
    onKeyDown={event => {
      if (event.nativeEvent.isComposing) return;
      if (event.key === 'Enter') { event.preventDefault(); onFinish(event.currentTarget.value); }
      if (event.key === 'Escape') { event.stopPropagation(); onFinish(null); }
    }} />));
  input!.focus({ preventScroll: true });
  input!.select();
  return { read: () => input!.value, remove: () => root.unmount() };
}

type Rectangle = { x: number; y: number; w: number; h: number; className: string };
export function mountTodoMap(root: Root) {
  return (box?: { width: number; height: number; viewBox: string; rects: Rectangle[] }) => flushSync(() => root.render(box
    ? <svg width={box.width} height={box.height} viewBox={box.viewBox}>
      <rect className="mv" rx={10} />
      {box.rects.map(({ x, y, w, h, className }, index) => <rect key={index} className={className} x={x} y={y} width={w} height={h} rx={8} />)}
    </svg> : null));
}

type Edge = { key: string; dashed: boolean; leaving?: boolean };
function TodoEdge({ edge, register }: { edge: Edge; register: (key: string, path: SVGPathElement | null) => void }) {
  const path = useRef<SVGPathElement>(null);
  useLayoutEffect(() => {
    const node = path.current!;
    node.classList.add('new');
    const timer = setTimeout(() => node.classList.remove('new'), 900);
    register(edge.key, node);
    return () => { clearTimeout(timer); register(edge.key, null); };
  }, [edge.key, register]);
  return <path ref={path} className={`td-edge${edge.dashed ? ' pend' : ''}${edge.leaving ? ' out' : ''}`}
    pathLength={edge.dashed ? undefined : 1} onAnimationEnd={event => event.currentTarget.classList.remove('new')} />;
}

export function mountTodoEdges(root: Root, register: (key: string, path: SVGPathElement | null) => void,
  temporary: (path: SVGPathElement | null) => void) {
  return (edges: Edge[]) => flushSync(() => root.render(<>
    {edges.map(edge => <TodoEdge key={edge.key} edge={edge} register={register} />)}
    <path ref={temporary} className="temp" />
  </>));
}

export function mountTodoStack(root: Root, onExpand: () => void) {
  let button: HTMLButtonElement | null = null;
  return {
    render(label: string, done: string) {
      flushSync(() => root.render(<Button className="td-stack" aria-expanded={false}
        ref={node => { button = node; }} onClick={onExpand}>
        <span className="td-pm" role="img" aria-label={done}>
          <svg viewBox="0 0 16 16" aria-hidden="true"><path className="ck-path" pathLength="1" d="M3.2 8.6l3.1 3.1 6.5-7.2" /></svg>
        </span>
        <span>{label}</span>
        <span className="td-chev"><svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7" /></svg></span>
      </Button>));
      return button!;
    },
    remove() { root.unmount(); },
  };
}

export function mountTodoCanvas(root: Root, onPointerDown: (event: PointerEvent) => void) {
  let canvas: HTMLDivElement | null = null;
  flushSync(() => root.render(<div className="td-canvas" role="list" ref={node => { canvas = node; }}
    onPointerDown={event => onPointerDown(event.nativeEvent)} />));
  return canvas!;
}
