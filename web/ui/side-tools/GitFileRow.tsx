import type { CSSProperties } from 'react';
import { Button } from '../components/Button';
import { ToolIcon } from './ToolIcon';
import type { SideToolsTranslation } from './translations';

export type GitFile = {
  key: string;
  label: string;
  type: string;
  name: string;
  directory: string;
  state: string;
  stateTitle: string;
  added: number;
  removed: number;
};

export function GitCounts({ added, removed }: { added: number; removed: number }) {
  return <span className="cn">{added !== 0 && <span className="a">+{added}</span>}
    {added !== 0 && removed !== 0 && ' '}{removed !== 0 && <span className="d">−{removed}</span>}</span>;
}

export function GitFileRow({ file, level = 0, showDirectory = true, translate: t }: {
  file: GitFile;
  level?: number;
  showDirectory?: boolean;
  translate: SideToolsTranslation;
}) {
  return <div className={`fr${file.state === 'D' ? ' del' : ''}`} role="treeitem" aria-level={level + 1} tabIndex={-1}
    style={{ '--lv': level } as CSSProperties} data-key={file.key} aria-label={file.label}>
    <span className="ft" aria-hidden="true">{file.type}</span><span className="nm">{file.name}</span>
    {showDirectory ? <span className="dir">{file.directory}</span> : <span className="sp" />}
    <GitCounts added={file.added} removed={file.removed} />
    <span className="acts">
      <Button className="btn btn-icon sm" tabIndex={-1} data-act="diff" aria-label={t('git.openDiff')} title={t('git.openDiff')}><ToolIcon name="diff" /></Button>
      <Button className="btn btn-icon sm" tabIndex={-1} data-act="use" aria-label={t('git.use')} title={t('git.use')}><ToolIcon name="chat" /></Button>
    </span>
    <Button className="btn btn-icon sm more" tabIndex={-1} data-act="more" aria-label={t('git.more')} aria-expanded={false}><ToolIcon name="more" /></Button>
    <span className={`st ${file.state}`} title={file.stateTitle} aria-hidden="true">{file.state}</span>
  </div>;
}
