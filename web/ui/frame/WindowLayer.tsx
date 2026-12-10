import { flushSync } from 'react-dom';
import { useCallback, type PointerEvent as ReactPointerEvent } from 'react';
import { Button } from '../components/Button';
import { useShownMotion } from '../components/useShownMotion';
import type { SurfaceRoot } from '../components/MessageOverlays';

const paths = {
  min: 'M5 18h14',
  max: 'M5 5h14v14H5z',
  restore: 'M8 8V5h11v11h-3M5 8h11v11H5z',
  close: 'M6 6l12 12M18 6 6 18',
  back: 'M15 5l-7 7 7 7',
  swap: 'M4 8h13l-3-3M20 16H7l3 3',
};

type WindowView = {
  id: string;
  label: string;
  state: string;
  x: number;
  y: number;
  w: number;
  h: number;
  zIndex: number;
  front: boolean;
  max: boolean;
  min: boolean;
  behind: boolean;
  paused: boolean;
};
type Labels = Record<'back' | 'minimize' | 'maximize' | 'restore' | 'close', string>;
type Actions = {
  focus: (id: string) => void;
  close: (id: string) => void;
  minimize: (id: string) => void;
  toggleMax: (id: string, fromTitle?: boolean) => void;
  drag: (id: string, event: ReactPointerEvent<HTMLDivElement>, resize: boolean) => void;
  body: (id: string, node: HTMLDivElement | null) => void;
};

function WindowButton({ kind, symbol, label, className, onClick }: {
  kind: 'min' | 'max' | 'close'; symbol: keyof typeof paths; label: string; className: string; onClick: () => void;
}) {
  return <Button data-w={kind} className={`wbtn ${className}`} title={label} aria-label={label}
    onClick={event => { event.stopPropagation(); onClick(); }}>
    <svg className="i" viewBox="0 0 24 24"><path d={paths[symbol]} /></svg>
  </Button>;
}

function Window({ view, labels, actions }: { view: WindowView; labels: Labels; actions: Actions }) {
  const { id, label, state, x, y, w, h, zIndex, front, max, min, behind, paused } = view;
  const stateLabel = useShownMotion<HTMLSpanElement>(Boolean(state), { kind: 'fast' });
  const bodyRef = useCallback((node: HTMLDivElement | null) => { actions.body(id, node); }, [id, actions]);
  return <div role="group" aria-label={label} data-host={id} className={`win${front ? ' front' : ''}${max ? ' max' : ''}${min ? ' min' : ''}`}
    data-behind={behind ? '' : undefined} data-paused={paused ? '' : undefined}
    style={{ left: x, top: y, width: w, height: h, zIndex }}
    onPointerDownCapture={() => actions.focus(id)}>
    <div className="win-bar" onPointerDown={event => actions.drag(id, event, false)} onDoubleClick={event => {
      if (!(event.target as Element).closest?.('[data-w]')) actions.toggleMax(id, true);
    }}>
      <WindowButton kind="min" symbol="back" label={labels.back} className="back" onClick={() => actions.minimize(id)} />
      <svg className="i s" viewBox="0 0 24 24"><path d={paths.swap} /></svg>
      <span className="host" title={label}>{label}</span>
      <span className="state" ref={stateLabel}>{state}</span>
      <span className="sp" />
      <WindowButton kind="min" symbol="min" label={labels.minimize} className="mn" onClick={() => actions.minimize(id)} />
      <WindowButton kind="max" symbol={max ? 'restore' : 'max'} label={max ? labels.restore : labels.maximize}
        className="mx" onClick={() => actions.toggleMax(id)} />
      <WindowButton kind="close" symbol="close" label={labels.close} className="x" onClick={() => actions.close(id)} />
    </div>
    <div className="win-body" ref={bodyRef}><div className="win-shield" /></div>
    <div className="win-grip" onPointerDown={event => actions.drag(id, event, true)} />
  </div>;
}

export function mountWindowLayer(root: SurfaceRoot, actions: Actions) {
  return {
    draw(views: WindowView[], labels: Labels) {
      flushSync(() => root.render(views.map(view => <Window key={view.id} view={view} labels={labels} actions={actions} />)));
    },
    dispose() { root.unmount(); },
  };
}
