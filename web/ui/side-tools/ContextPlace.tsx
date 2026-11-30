import { Button } from '../components/Button';
import { ContextState, type ContextStatus } from './ContextFindings';
import type { SideToolsTranslation } from './translations';

export type ContextPlaceProps = {
  cwd: string;
  summary: { text: string; changed: boolean } | null;
  status: ContextStatus | null;
  translate: SideToolsTranslation;
  openSettings: (folder: string | null) => void;
};

export function ContextPlace({ cwd, summary, status, translate: t, openSettings }: ContextPlaceProps) {
  return <>
    <div className="t">
      <code>{cwd}</code>
      {summary && <span className={summary.changed ? 's chg' : 's'}>{summary.text}</span>}
      {status && <ContextState status={status} translate={t} />}
    </div>
    <Button className="tbtn" data-act="placeOpen" onClick={() => openSettings(cwd || null)}>{t('sessionContext.place.open')}</Button>
  </>;
}
