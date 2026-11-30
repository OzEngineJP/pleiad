import { Button } from '../components/Button';
import { Fragment } from 'react';
import { ToolIcon } from './ToolIcon';
import { GitFileRow, type GitFile } from './GitFileRow';
import { WorktreeActions, type WorktreeActionsProps } from './WorktreeActions';
import type { SideToolsTranslation } from './translations';

type WorktreeRow = {
  path: string;
  shortPath: string;
  branch: string;
  badge: string;
  badgeClass: string;
  summary: string;
  date: string;
  open: boolean;
  note?: string;
  clean?: boolean;
  restriction?: string;
  groups?: { title: string; files: GitFile[] }[];
  actions?: WorktreeActionsProps['model'];
};

export type WorktreeListProps = {
  rows?: WorktreeRow[];
  failed: boolean;
  partial: boolean;
  onToggle: (path: string) => void;
  translate: SideToolsTranslation;
};

function Skeleton({ width }: { width: string }) {
  return <span className="history-line" style={{ width }} />;
}

const loadingWidths = ['46%', '38%', '52%'];

export function WorktreeList({ rows, failed, partial, onToggle, translate: t }: WorktreeListProps) {
  if (failed) return <div className="git-empty">{t('git.failed')}</div>;
  if (!rows) return loadingWidths.map(width => <div className="wrow sk" aria-hidden="true" key={width}>
    <ToolIcon name="branch" /><span style={{ minWidth: 0, display: 'block' }}>
      <span className="b"><Skeleton width={width} /></span><span className="p"><Skeleton width="62%" /></span>
      <span className="m"><Skeleton width="52%" /></span>
    </span><span className="tm" />
  </div>);
  return rows.map((row, index) => <div key={row.path}>
    <Button className="wrow" aria-expanded={row.open} data-wi={index} onClick={() => onToggle(row.path)}>
      <ToolIcon name="branch" /><span style={{ minWidth: 0 }}>
        <span className="b"><code>{row.branch}</code>{row.badge && <span className={`wbadge ${row.badgeClass}`}>{row.badge}</span>}</span>
        <span className="p" title={row.path}>…/{row.shortPath}</span>
        {partial ? <span className="m ph" aria-hidden="true"><Skeleton width="52%" /></span> : <span className="m">{row.summary}</span>}
      </span><span className="tm">{row.date}<span className="chev"><ToolIcon name="chevron" /></span></span>
    </Button>
    <div className={`fold${row.open ? '' : ' shut'}`} inert={!row.open}><div><div className="wdet" data-wd={index}>
      {row.open && <>
        {row.note && <div className="git-empty">{row.note}</div>}
        {row.groups?.map(group => <Fragment key={group.title}>
          <div className="gh">{group.title} {group.files.length}</div>
          <div className="tree" role="tree" aria-label={group.title}>
            {group.files.map(file => <GitFileRow key={file.key} file={file} translate={t} />)}
          </div>
        </Fragment>)}
        {row.clean && <div className="gh plain">{t('git.wtNone')}</div>}
        {row.restriction && <div className="safe">{row.restriction}</div>}
        {row.actions && <WorktreeActions model={row.actions} translate={t} />}
      </>}
    </div></div></div>
  </div>);
}
