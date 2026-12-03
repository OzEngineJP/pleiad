import { Button } from '../components/Button';
import { BrowserIcon } from './BrowserIcon';
import type { SideToolsTranslation } from './translations';

type Download = {
  id: string;
  name: string;
  state: string;
  path?: string;
  stoppable?: boolean;
  received: number;
  total: number;
};

export type DownloadRowsProps = {
  records: Download[];
  subtext: (record: Download) => string;
  translate: SideToolsTranslation;
  onOpen: (path: string, button: HTMLButtonElement) => void;
  onMenu: (path: string, button: HTMLButtonElement) => void;
  onStop: (record: Download) => void;
  sheet?: { close: () => void; closeButton: (button: HTMLButtonElement | null) => void };
};

export function DownloadRows({ records, subtext, translate: t, onOpen, onMenu, onStop, sheet }: DownloadRowsProps) {
  const rows = records.map(record => {
    const running = record.state === 'downloading';
    const path = record.state === 'completed' ? record.path : undefined;
    const progress = record.total > 0 ? Math.min(100, Math.round((Number(record.received) || 0) / record.total * 100)) : 0;
    const action = t('tabs:downloads.actions', { name: record.name });
    const stop = t('tabs:downloads.stop');
    return <div key={record.id} data-id={record.id} role="listitem"
      className={running ? 'dl-row is-run' : record.state === 'failed' ? 'dl-row bad' : 'dl-row'}>
      <Button className="dl-main" disabled={!path} onClick={event => path && onOpen(path, event.currentTarget)}>
        <BrowserIcon name="file" />
        <span className="dl-tx"><span className="dl-name">{record.name}</span><span className="dl-sub">{subtext(record)}</span></span>
      </Button>
      {running && record.stoppable && <Button className="bu-icon" title={stop} aria-label={stop} onClick={() => onStop(record)}>
        <BrowserIcon name="close" />
      </Button>}
      {path && <Button className="bu-icon" title={action} aria-label={action} aria-haspopup="menu" onClick={event => onMenu(path, event.currentTarget)}>
        <BrowserIcon name="dots" />
      </Button>}
      {running && <div className="dl-bar"><i style={{ width: `${progress}%` }} /></div>}
    </div>;
  });
  if (!sheet) return rows;
  const close = t('tabs:downloads.close');
  return <>
    <div className="dl-sheet-head">
      <span>{t('tabs:downloads.title')}</span>
      <Button className="bu-icon" ref={sheet.closeButton} title={close} aria-label={close} onClick={sheet.close}>
        <BrowserIcon name="close" />
      </Button>
    </div>
    <div className="dl-sheet-list" role="list">{rows}</div>
  </>;
}
