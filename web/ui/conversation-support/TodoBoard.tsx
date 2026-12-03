import { flushSync } from 'react-dom';
import { Button } from '../components/Button';
import type { SurfaceRoot } from '../components/MessageOverlays';

type BoardGroup = {
  id: string | null;
  name: string;
  rows: { id?: string; title: string; conversation?: string }[];
};

type Notice = { text: string; actionLabel?: string; onAction?: () => void };
type Board = {
  detail: string;
  groups: BoardGroup[];
  emptyLabel: string;
  openLabel: string;
  onOpen: () => void;
  moreLabel: string;
  onMore?: () => void;
  busy?: boolean;
};

function BoardNotice({ text, actionLabel, onAction }: Notice) {
  return <>
    <p className="td-tab-state" role="status">{text}</p>
    {actionLabel && <Button className="td-tab-action" onClick={onAction}>{actionLabel}</Button>}
  </>;
}

function TodoBoard({ detail, groups, emptyLabel, openLabel, onOpen, moreLabel, onMore, busy }: Board) {
  return <>
    <div className="td-board-head">
      <span className="td-tab-state">{detail}</span>
      <Button className="td-board-link" onClick={onOpen}>{openLabel}
        <svg className="i" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M14 4h6v6M20 4l-9 9" /><path d="M19 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h4" />
        </svg>
      </Button>
    </div>
    {groups.map(group => <section className="td-board-group" key={group.id ?? 'unset'}>
      <h3>{group.name}</h3>
      {group.rows.length ? <ul>
        {group.rows.map((row, index) => <li key={row.id ?? index}>
          {row.title}{row.conversation !== undefined && <small>{row.conversation}</small>}
        </li>)}
      </ul> : <BoardNotice text={emptyLabel} />}
    </section>)}
    {onMore && <Button className="td-tab-action" disabled={busy} onClick={onMore}>{moreLabel}</Button>}
  </>;
}

export function mountTodoBoard(root: SurfaceRoot) {
  return (view: Board | Notice | null) => flushSync(() => root.render(
    view && ('groups' in view ? <TodoBoard {...view} /> : <BoardNotice {...view} />),
  ));
}
