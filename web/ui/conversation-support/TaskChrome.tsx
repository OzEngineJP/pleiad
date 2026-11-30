import { Button } from '../components/Button';

export type TaskChromeProps = {
  row: { sessionId: string; windows: number; profileName?: string; profile?: { dir?: string }; state?: string };
  busy: boolean;
  t: (key: string) => string;
  open: (sessionId: string) => void;
  close: (row: TaskChromeProps['row'], anchor: HTMLButtonElement) => void;
};

export function TaskChrome({ row, busy, t, open, close }: TaskChromeProps) {
  // i18n-dynamic: ui:taskChrome.
  const word = (key: string) => t(`taskChrome.${key}`);
  const state = row.state && ['running', 'paused', 'stopped', 'idle'].includes(row.state) ? row.state : 'idle';
  return <>
    <span className="tc-task-chrome-mark">Chrome</span>
    <span className="tc-task-chrome-profile">{row.profileName || row.profile?.dir || word('unknown')}</span>
    <span className="tc-task-chrome-state">{word(state)}</span>
    <Button className="tc-task-chrome-view" onClick={() => open(row.sessionId)}>{word('view')}</Button>
    <Button className="tc-task-chrome-close" title={word('close')} aria-label={word('close')}
      disabled={busy} onClick={event => close(row, event.currentTarget)}>×</Button>
  </>;
}
