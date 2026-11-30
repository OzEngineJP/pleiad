import { useRef } from 'react';
import { Button } from '../components/Button';
import { Dialog } from '../components/Dialog';
import type { changeRows } from '../../change-log.mjs';

export type ChangeLogProps = {
  title: string;
  rows: ReturnType<typeof changeRows>;
  opener: HTMLElement | null;
  labels: { heading: string; close: string; closeHint: string; empty: string };
  formatDate: (value: string | number) => string;
  onClose: () => void;
};

export function ChangeLog({ title, rows, opener, labels, formatDate, onClose }: ChangeLogProps) {
  const close = useRef<HTMLButtonElement>(null);
  return <Dialog className="cl-dialog" label={labels.heading} opener={opener} onClose={onClose} initialFocus={close}>
    <div className="cl-in">
      <div className="cl-handle" />
      <div className="cl-head">
        <div className="cl-titles"><h3>{labels.heading}</h3><span className="cl-sub">{title}</span></div>
        <Button ref={close} className="btn btn-icon" aria-label={labels.close} title={labels.closeHint} onClick={onClose}>
          <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M6 18L18 6" /></svg>
        </Button>
      </div>
      <div className="cl-body">
        {!rows.length && <p className="cl-empty">{labels.empty}</p>}
        {rows.map((row, index) => <div key={index} className={`cl-row${row.ai ? ' ai' : ''}`}>
          <div className="cl-line"><span className="cl-when">{formatDate(row.at)}</span>
            <b className="cl-field">{String(row.label)}</b><span className="cl-by">{String(row.byText)}</span></div>
          <div className="cl-change"><span className="cl-from">{String(row.from)}</span>
            <span className="cl-arrow">→</span><span className="cl-to">{String(row.to)}</span></div>
          {row.reason && <div className="cl-reason">{String(row.reason)}</div>}
        </div>)}
      </div>
    </div>
  </Dialog>;
}
