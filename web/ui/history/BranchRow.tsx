import type { CSSProperties } from 'react';
import { Button } from '../components/Button';

export interface BranchTip {
  id: string;
  name: string;
  label: string;
  note: string;
  excerpt: boolean;
  x: number;
  growing: boolean;
  /** Set once the tip starts to emerge from a new edge; null for an existing branch. */
  reveal: number | null;
}

export interface BranchEdge {
  key: string;
  d: string;
  className: string;
  session?: string;
  /** Drawn part of a growing edge, 0 to 1. */
  growth?: number | null;
}

export interface BranchRowProps {
  width: number;
  edges: BranchEdge[];
  tips: BranchTip[];
  selected: string;
  locked: boolean;
  pick: (id: string) => void;
  navigate: (event: KeyboardEvent, id: string) => void;
}

/** Contents of one `.branch-row`; web/branch-view.mjs owns the geometry and the motion. */
export function BranchRow({ width, edges, tips, selected, locked, pick, navigate }: BranchRowProps) {
  return <div className="branch-track" style={{ width: `${width}px` }}>
    <svg className="branch-edges" aria-hidden="true" width={width}>
      {edges.map(({ key, d, className, session, growth }) => <path key={key} d={d} className={className} data-session={session}
        {...(growth == null ? null : {
          pathLength: '1', style: { strokeDasharray: '1', strokeDashoffset: String(1 - growth) },
        })} />)}
    </svg>
    {tips.map(({ id, name, label, note, excerpt, x, growing, reveal }) => <Button key={id}
      className={`branch-tip${growing ? ' growing' : ''}${reveal === null ? '' : ' emerging'}`}
      style={{ left: `${x}px`, ...(reveal === null ? null : { '--reveal': String(reveal) }) } as CSSProperties}
      disabled={locked} data-session={id} title={name} aria-label={label} aria-pressed={id === selected}
      onClick={() => pick(id)} onKeyDown={event => navigate(event.nativeEvent, id)}>
      <svg className="branch-ring" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="5" /></svg>
      <span className={excerpt ? 'branch-name ex' : 'branch-name'}>{name}</span>
      <span className="branch-note">{note}</span>
    </Button>)}
  </div>;
}
