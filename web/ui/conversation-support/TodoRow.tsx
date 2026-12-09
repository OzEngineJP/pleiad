import { flushSync } from 'react-dom';
import { Button } from '../components/Button';
import type { SurfaceRoot } from '../components/MessageOverlays';

type Labels = { answer: string; wakeConfirm: string; wakeBack: string; wakeCancel: string };

/**
 * One ToDo row (list) or box (flow): the mark, the title (pressing it opens the item's page), and the small icons on the right
 * (◆ answer in the chat, child conversation, assignee, the AI change badge, deliverables). In a bot's ToDo the meta line also
 * names the thread that added the item ("thread title ↗") when it is not the open thread. web/session-todo.mjs fills the parts.
 */
export function mountTodoRow(root: SurfaceRoot, labels: Labels) {
  flushSync(() => root.render(<>
    <span className="td-grip" aria-hidden="true"><svg viewBox="0 0 12 16" aria-hidden="true">
      {[3.5, 8, 12.5].map(y => <g key={y}><circle cx="4" cy={y} r="1.1" /><circle cx="8" cy={y} r="1.1" /></g>)}
    </svg></span>
    <Button className="td-mark" role="checkbox" />
    <div className="td-content">
      <Button className="td-open" aria-haspopup="dialog"><span className="td-title" /></Button>
      <div className="td-meta" hidden>
        <span className="td-task-issue" /><span className="td-turn" hidden />
        <span className="td-wake" hidden>
          <span className="td-wake-icon" hidden /><time hidden /><span className="td-wake-text" />
        </span>
        <Button className="td-wake-actions" hidden aria-expanded={false}>
          <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v.01M12 12v.01M12 19v.01" strokeWidth="2.6" /></svg>
        </Button>
        <Button className="td-origin" hidden />
        <span className="td-wake-menu" hidden>
          <Button className="td-wake-cancel" hidden /><span className="td-wake-confirm" hidden>
            <strong>{labels.wakeConfirm}</strong>
            <Button className="btn td-wake-back">{labels.wakeBack}</Button>
            <Button className="btn btn-primary td-wake-do">{labels.wakeCancel}</Button>
          </span>
        </span>
      </div>
    </div>
    <span className="td-icons">
      <Button className="td-ask" hidden aria-label={labels.answer} title={labels.answer}>◆</Button>
      <Button className="td-ic td-child" hidden>
        <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 4v7a4 4 0 0 0 4 4h9" /><path d="m15 11 4 4-4 4" /></svg>
      </Button>
      <span className="td-owner" role="img" hidden>
        <svg className="i td-person" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8.5" r="3.5" /><path d="M5 19.5a7 7 0 0 1 14 0" /></svg>
        <span className="td-owner-logo" />
      </span>
      <span className="td-by" role="img" hidden><span className="td-logo" /><span /></span>
      <Button className="td-badge" hidden aria-haspopup="dialog" aria-expanded={false}>
        <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" /></svg>
        <span />
      </Button>
    </span>
    <span className="td-port" aria-hidden="true"><svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="4.5" /></svg></span>
  </>));
  return () => root.unmount();
}
