import { createPortal, flushSync } from 'react-dom';
import type { SurfaceRoot as Root } from '../components/MessageOverlays';
import { useLayoutEffect, useRef } from 'react';
import { Button } from '../components/Button';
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
    if (!active || !strip) return active;
    panel.setAttribute('aria-labelledby', active.id);
    if (focus || (previous && !previous.isConnected)) active.focus({ preventScroll: true });
    const row = active.parentElement!;
    if (row.parentElement !== strip) return active;
    const bounds = strip.getBoundingClientRect(), tab = row.getBoundingClientRect();
    if (tab.left < bounds.left) strip.scrollLeft -= Math.ceil(bounds.left - tab.left);
    else if (tab.right > bounds.right) strip.scrollLeft += Math.ceil(tab.right - bounds.right);
    return active;
  };
}

type Rectangle = { x: number; y: number; w: number; h: number; className: string };
/** The flow's position map; the returned function draws it (nothing without a box) and returns the visible-area rectangle. */
export function mountTodoMap(root: Root) {
  let view: SVGRectElement | null = null;
  return (box?: { width: number; height: number; viewBox: string; rects: Rectangle[] }) => { flushSync(() => root.render(box
    ? <svg width={box.width} height={box.height} viewBox={box.viewBox}>
      <rect className="mv" rx={10} ref={node => { view = node; }} />
      {box.rects.map(({ x, y, w, h, className }, index) => <rect key={index} className={className} x={x} y={y} width={w} height={h} rx={8} />)}
    </svg> : null)); return view; };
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

/** The "N done" stack box in the list; it is added at the end of parent and removed with remove(). */
export function mountTodoStack(root: Root, parent: HTMLElement, onExpand: () => void) {
  let button: HTMLButtonElement | null = null;
  return {
    render(label: string, done: string) {
      flushSync(() => root.render(createPortal(<div className="support-host"><Button className="td-stack" aria-expanded={false}
        ref={node => { button = node; }} onClick={onExpand}>
        <span className="td-pm" role="img" aria-label={done}>
          <svg viewBox="0 0 16 16" aria-hidden="true"><path className="ck-path" pathLength="1" d="M3.2 8.6l3.1 3.1 6.5-7.2" /></svg>
        </span>
        <span>{label}</span>
        <span className="td-chev"><svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7" /></svg></span>
      </Button></div>, parent)));
      return button!;
    },
    remove() { root.unmount(); },
  };
}

/** The list/flow canvas with the edge layer and the hidden box that holds the measuring row. */
export function mountTodoCanvas(root: Root, onPointerDown: (event: PointerEvent) => void) {
  const parts = {} as { canvas: HTMLDivElement; svg: SVGSVGElement; measBox: HTMLDivElement };
  flushSync(() => root.render(<div className="td-canvas" role="list" ref={node => { if (node) parts.canvas = node; }}
    onPointerDown={event => onPointerDown(event.nativeEvent)}>
    <svg className="td-edges" aria-hidden="true" ref={node => { if (node) parts.svg = node; }} />
    {/* A zero-height box: with no items the invisible measuring row does not overflow the panel (offsetHeight still measures) */}
    <div className="td-meas-box" ref={node => { if (node) parts.measBox = node; }} />
  </div>));
  return parts;
}
