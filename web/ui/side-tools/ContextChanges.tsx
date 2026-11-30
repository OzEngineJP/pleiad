import { Fragment } from 'react';
import { Button } from '../components/Button';
import { RunArc } from '../history/ConversationHeader';
import { lineDiff, visibleDiffLines } from '../../line-diff-model.mjs';

type ContextFile = { path: string; beforeMissing?: boolean; before?: string; after: string | null; removed?: boolean };
export type ContextChangesProps = {
  count: number;
  descriptions: string[];
  difference: { files?: ContextFile[]; error?: string } | null;
  expanded: boolean;
  busy: boolean;
  loading: boolean;
  running: boolean;
  translate: (key: string, params?: Record<string, unknown>) => string;
  onToggle: () => void;
  onRefresh: () => void;
};

function FileDifference({ file, translate: t }: { file: ContextFile; translate: ContextChangesProps['translate'] }) {
  return <>
    <h5>{file.path}</h5>
    {file.beforeMissing && <p className="cx-sub">{t('sessionContext.diff.beforeMissing')}</p>}
    {file.removed ? <p className="cx-sub">{t('sessionContext.diff.removed')}</p>
      : file.after === null ? <p className="cx-sub">{t('sessionContext.diff.tooLarge')}</p>
      : <div className="scx-lines">
        {visibleDiffLines(lineDiff(file.beforeMissing ? '' : file.before ?? '', file.after)).map((row, index) =>
          'skip' in row
            ? <div className="skip" key={index}>{t('sessionContext.diff.same', { count: row.skip })}</div>
            : <div className={row.t === '-' ? 'del' : row.t === '+' ? 'add' : undefined} key={index}>
              <span className="g">{row.t === '-' ? '−' : row.t === '+' ? '+' : ''}</span><span>{row.s || ' '}</span>
            </div>)}
      </div>}
  </>;
}

export function ContextChanges({ count, descriptions, difference, expanded, busy, loading, running, translate: t, onToggle, onRefresh }: ContextChangesProps) {
  const reloadLabel = loading ? t('pending.reloading') : t('sessionContext.changed.continue');
  return <div className="scx-notice" role="status">
    <p><span className="cx-strong">{t('sessionContext.changed.title', { count })}</span>
      {descriptions.map((text, index) => <Fragment key={index}><br /><span className="cx-sub">{text}</span></Fragment>)}
    </p>
    <div className="acts">
      <Button className="btn btn-primary" disabled={busy || running} title={running ? t('sessionContext.changed.afterReply') : undefined} onClick={onRefresh}>
        {loading && <span className="run" aria-hidden="true"><RunArc /></span>}{reloadLabel}
      </Button>
      <Button className="btn" aria-expanded={expanded} onClick={onToggle}>{expanded ? t('sessionContext.changed.hideDiff') : t('sessionContext.changed.showDiff')}</Button>
    </div>
    <p className="cx-sub">{t('sessionContext.changed.note')}</p>
    {expanded && <div className="scx-diff">
      {difference?.error ? <p className="cx-strong">{difference.error}</p>
        : difference?.files?.length ? difference.files.map(file => <FileDifference key={file.path} file={file} translate={t} />)
        : <p className="cx-sub">{difference ? t('sessionContext.diff.noChange') : t('sessionContext.diff.loading')}</p>}
    </div>}
  </div>;
}
