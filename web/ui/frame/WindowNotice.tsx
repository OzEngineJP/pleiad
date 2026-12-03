import { flushSync } from 'react-dom';
import { Button } from '../components/Button';
import type { SurfaceRoot } from '../components/MessageOverlays';

type Notice = {
  kind: 'wait' | 'box';
  title: string;
  body: string;
  code: string;
  actionLabel: string;
};

function WindowNotice({ notice, onAction }: { notice: Notice; onAction?: () => void }) {
  return <div className="box">
    {notice.kind === 'wait' ? <div className="wait">
      <svg className="rm-spin" viewBox="0 0 16 16" aria-hidden="true">
        <circle className="rm-spin-track" cx="8" cy="8" r="6" />
        <path className="rm-spin-arc" d="M8 2a6 6 0 0 1 6 6" />
      </svg>
      <span>{notice.title}</span>
    </div> : <>
      <h6>{notice.title}</h6>
      {notice.code && <div className="code">{notice.code}</div>}
      {notice.body && <p>{notice.body}</p>}
      {onAction && <Button className="btn btn-primary" onClick={onAction}>{notice.actionLabel}</Button>}
    </>}
  </div>;
}

export function mountWindowNotice(root: SurfaceRoot) {
  return (notice: Notice | null, onAction?: () => void) => {
    flushSync(() => root.render(notice && <WindowNotice notice={notice} onAction={onAction} />));
  };
}
