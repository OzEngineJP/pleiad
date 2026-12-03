import { createElement } from 'react';
import { railMarker } from '../../conversation-nav.mjs';
import { Excerpt, type TocPiece } from './TocRows';

type LegendItem = { key: 'now' | 'pending' | 'compact' | 'branch'; label: string; active: boolean };

export function RailTip({ at, pieces, legend }: { at: string; pieces: TocPiece[]; legend: LegendItem[] }) {
  return <>
    <span className="nav-tip-time">{at}</span>
    <span className="nav-tip-text"><Excerpt pieces={pieces} /></span>
    <div className="nav-tip-legend" aria-hidden="true">
      {legend.map(({ key, label, active }) => <span key={key} className={[active && 'on', (key === 'now' || key === 'pending') && key].filter(Boolean).join(' ')}>
        <svg className="nav-g" width="13" height="13" viewBox="0 0 13 13" aria-hidden="true">
          {railMarker(key).map(([tag, { class: className, ...attrs }], index) => createElement(tag, { ...attrs, className, key: index }))}
        </svg>{label}
      </span>)}
    </div>
  </>;
}
