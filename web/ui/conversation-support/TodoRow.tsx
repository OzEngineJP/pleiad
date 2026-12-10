import { createPortal, flushSync } from 'react-dom';
import { historyIcon } from '../../icons.mjs';
import { Button } from '../components/Button';
import { Glyph } from '../components/Glyph';
import type { SurfaceRoot } from '../components/MessageOverlays';

type Labels = { answer: string; wakeConfirm: string; wakeBack: string; wakeCancel: string };
export type TodoRowParts = Record<'mark' | 'open' | 'title' | 'meta' | 'ask' | 'owner' | 'ownerLogo' | 'task' | 'issue' | 'turn'
  | 'wake' | 'wakeIcon' | 'wakeTime' | 'wakeText' | 'wakeActions' | 'wakeMenu' | 'wakeCancel' | 'wakeConfirm' | 'wakeBack'
  | 'wakeDo' | 'origin' | 'by' | 'byLogo' | 'byText' | 'badge' | 'badgeN', HTMLElement>;

/**
 * One ToDo row (list) or box (flow): the mark, the title (pressing it opens the item's page), and the small icons on the right
 * (◆ answer in the chat, child conversation, assignee, the AI change badge, deliverables). In a bot's ToDo the meta line also
 * names the thread that added the item ("thread title ↗") when it is not the open thread. The row is added at the end of
 * parent; web/session-todo.mjs fills the returned parts and moves the row. Without an id it is the hidden measuring row.
 */
export function mountTodoRow(root: SurfaceRoot, parent: HTMLElement, labels: Labels, id?: string) {
  let node: HTMLDivElement | null = null;
  const parts = {} as TodoRowParts;
  const part = (key: keyof TodoRowParts) => (element: HTMLElement | null) => { if (element) parts[key] = element; };
  const row = () => <>
    <span className="td-grip" aria-hidden="true"><svg viewBox="0 0 12 16" aria-hidden="true">
      {[3.5, 8, 12.5].map(y => <g key={y}><circle cx="4" cy={y} r="1.1" /><circle cx="8" cy={y} r="1.1" /></g>)}
    </svg></span>
    <Button className="td-mark" role="checkbox" ref={part('mark')} />
    <div className="td-content">
      <Button className="td-open" aria-haspopup="dialog" ref={part('open')}><span className="td-title" ref={part('title')} /></Button>
      <div className="td-meta" hidden ref={part('meta')}>
        <span className="td-task-issue" ref={part('issue')} /><span className="td-turn" hidden ref={part('turn')} />
        <span className="td-wake" hidden ref={part('wake')}>
          <span className="td-wake-icon" hidden ref={part('wakeIcon')}><Glyph markup={historyIcon} /></span><time hidden ref={part('wakeTime')} /><span className="td-wake-text" ref={part('wakeText')} />
        </span>
        <Button className="td-wake-actions" hidden aria-expanded={false} ref={part('wakeActions')}>
          <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v.01M12 12v.01M12 19v.01" strokeWidth="2.6" /></svg>
        </Button>
        <Button className="td-origin" hidden ref={part('origin')} />
        <span className="td-wake-menu" hidden ref={part('wakeMenu')}>
          <Button className="td-wake-cancel" hidden ref={part('wakeCancel')} /><span className="td-wake-confirm" hidden ref={part('wakeConfirm')}>
            <strong>{labels.wakeConfirm}</strong>
            <Button className="btn td-wake-back" ref={part('wakeBack')}>{labels.wakeBack}</Button>
            <Button className="btn btn-primary td-wake-do" ref={part('wakeDo')}>{labels.wakeCancel}</Button>
          </span>
        </span>
      </div>
    </div>
    <span className="td-icons">
      <Button className="td-ask" ref={part('ask')} hidden aria-label={labels.answer} title={labels.answer}>◆</Button>
      <Button className="td-ic td-child" hidden ref={part('task')}>
        <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 4v7a4 4 0 0 0 4 4h9" /><path d="m15 11 4 4-4 4" /></svg>
      </Button>
      <span className="td-owner" role="img" hidden ref={part('owner')}>
        <svg className="i td-person" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8.5" r="3.5" /><path d="M5 19.5a7 7 0 0 1 14 0" /></svg>
        <span className="td-owner-logo" ref={part('ownerLogo')} />
      </span>
      <span className="td-by" role="img" hidden ref={part('by')}><span className="td-logo" ref={part('byLogo')} /><span ref={part('byText')} /></span>
      <Button className="td-badge" hidden aria-haspopup="dialog" aria-expanded={false} ref={part('badge')}>
        <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" /></svg>
        <span ref={part('badgeN')} />
      </Button>
    </span>
    <span className="td-port" aria-hidden="true"><svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="4.5" /></svg></span>
  </>;
  flushSync(() => root.render(createPortal(id == null
    ? <div className="td-item td-meas" aria-hidden="true" inert ref={element => { node = element; }}>{row()}</div>
    : <div className="td-item" role="listitem" data-id={id} ref={element => { node = element; }}>{row()}</div>, parent)));
  return { node: node!, parts, unmount: () => root.unmount() };
}
