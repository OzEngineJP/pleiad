import { Button } from '../components/Button';
import { t } from './history-text';

export function RunningToolControls({ expanded, overflow, onToggle, status }: {
  expanded: boolean; overflow: number; onToggle: () => void; status: string;
}) {
  return <>
    <Button className="running-tools-more" hidden={!overflow} aria-expanded={expanded} onClick={onToggle}>
      {expanded ? t('activity.toolsLess') : t('activity.toolsMore', { count: overflow })}
    </Button>
    <span className="visually-hidden" role="status">{status}</span>
  </>;
}
