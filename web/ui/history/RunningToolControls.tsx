import { ShownButton } from '../components/Shown';
import { t } from './history-text';

export function RunningToolControls({ expanded, overflow, onToggle, status }: {
  expanded: boolean; overflow: number; onToggle: () => void; status: string;
}) {
  return <>
    <ShownButton className="running-tools-more" shown={overflow > 0} aria-expanded={expanded} onClick={onToggle}>
      {expanded ? t('activity.toolsLess') : t('activity.toolsMore', { count: overflow })}
    </ShownButton>
    <span className="visually-hidden" role="status">{status}</span>
  </>;
}
