import { useState } from 'react';
import { GitDiffContent, type GitDiffContentProps } from './GitDiffContent';
import { Button } from '../components/Button';
import { untranslated } from './translations';

const paths = {
  back: 'M15 5l-7 7 7 7', use: 'M4.5 5.5h15v10.5H10l-5.5 4z M12 8.2v5M9.5 10.7h5',
  pf: 'M12 19V5M6 11l6-6 6 6', nf: 'M12 5v14M6 13l6 6 6-6',
  pc: 'M5 4.5h14M12 20V9M7 13.5l5-5 5 5', nc: 'M5 19.5h14M12 4v11M7 10.5l5 5 5-5',
  wrap: 'M4 6h16M4 12h12.5a3 3 0 0 1 0 6H12M14 15.5 11.5 18l2.5 2.5M4 18h4',
};

export type GitDiffAction = keyof typeof paths | 'inline' | 'side';
export type GitDiffViewProps = GitDiffContentProps & {
  file: { name: string; directory: string; type: string; state: string; stateTitle: string; added: number; removed: number };
  index: number;
  total: number;
  currentChange: number;
  narrow: boolean;
  wide: boolean;
  onAction: (action: GitDiffAction) => void;
};

export function GitDiffView({ file, index, total, currentChange, narrow, wide, onAction, ...diff }: GitDiffViewProps) {
  const [changeCount, setChangeCount] = useState(0);
  const t = diff.translate ?? untranslated;
  const side = diff.mode === 'side';
  const useDiff = t('git.useDiff');
  const icon = (action: keyof typeof paths, label: string, title = label, disabled = false) => <Button
    className="btn btn-icon sm" data-da={action} aria-label={label} title={title} aria-disabled={disabled || undefined}
    aria-pressed={action === 'wrap' ? diff.wrap : undefined} onClick={() => { if (!disabled) onAction(action); }}>
    <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d={paths[action]} /></svg>
  </Button>;
  return <>
    <div className="dv-top">
      <div className="dvh">
        {icon('back', t('git.diffBackTo'))}<span className="ft" aria-hidden="true">{file.type}</span>
        <span className="nm">{file.name}</span><span className="dir">{file.directory}</span>
        <span className="cn">{file.added !== 0 && <span className="a">+{file.added}</span>}
          {file.added !== 0 && file.removed !== 0 && ' '}{file.removed !== 0 && <span className="d">−{file.removed}</span>}</span>
        <span className={`st ${file.state}`} title={file.stateTitle}>{file.state}</span>{icon('use', useDiff)}
      </div>
      <div className="dvt" role="toolbar" aria-label={t('git.diffTools')}>
        <span className="grp2">
          {icon('pf', t('git.prevFile'), `${t('git.prevFile')} (Alt+↑)`, index === 0)}
          {icon('nf', t('git.nextFile'), `${t('git.nextFile')} (Alt+↓)`, index === total - 1)}
          <span className="pos">{t('git.filePos', { n: index + 1, total })}</span>
        </span>
        <span className="grp2">
          {icon('pc', t('git.prevChange'), `${t('git.prevChange')} (Shift+Alt+F5)`)}
          {icon('nc', t('git.nextChange'), `${t('git.nextChange')} (Alt+F5)`)}
          <span className="pos" data-pos="">{t('git.changePos', { n: changeCount ? Math.max(currentChange, 0) + 1 : 0, total: changeCount })}</span>
        </span>
        <span className="grow" />
        {!narrow && <span className="seg" role="group" aria-label={t('git.diffForm')}>
          <Button data-da="inline" aria-pressed={!side} onClick={() => onAction('inline')}>{t('git.inline')}</Button>
          <Button data-da="side" aria-pressed={side} aria-disabled={!wide || undefined}
            title={wide ? t('git.sideTitle') : t('git.sideNeedsWide')} onClick={() => { if (wide) onAction('side'); }}>{t('git.side')}</Button>
        </span>}
        {icon('wrap', t('git.wrap'), side ? t('git.wrapFixed') : t('git.wrap'), side)}
      </div>
    </div>
    <GitDiffContent {...diff} onChanges={count => { setChangeCount(count); diff.onChanges?.(count); }} />
  </>;
}
