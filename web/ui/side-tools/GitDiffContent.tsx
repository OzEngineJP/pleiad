import { useLayoutEffect, useRef, useState } from 'react';
import type { diffHTML } from '../../git-diff.mjs';
import { presentDiffMarkup } from '../../git-diff.mjs';
import { DelayedWait } from '../components/DelayedWait';
import { untranslated, type SideToolsTranslation } from './translations';

export type GitDiffContentProps = {
  diff?: Parameters<typeof diffHTML>[0] | null;
  failed?: boolean;
  mode?: 'inline' | 'side';
  wrap?: boolean;
  note?: string;
  open?: Set<number>;
  onExpand?: (gap: number) => void;
  onChanges?: (changes: number) => void;
  formatDiff: typeof diffHTML;
  translate?: SideToolsTranslation;
};

export function GitDiffContent({ diff, failed, mode = 'inline', wrap, note, open, onExpand, onChanges, formatDiff, translate: t = untranslated }: GitDiffContentProps) {
  const [expanded, setExpanded] = useState<{ diff: GitDiffContentProps['diff']; gaps: Set<number> }>();
  const gaps = open ?? (expanded?.diff === diff ? expanded?.gaps : undefined);
  const output = !failed && diff?.hunks?.length && !diff.binary ? formatDiff(diff, { mode, open: gaps }) : null;
  const changes = output?.changes ?? 0;
  const body = useRef<HTMLDivElement>(null);
  const markup = output?.html;
  useLayoutEffect(() => {
    if (body.current && markup) presentDiffMarkup(body.current, markup);
  }, [markup]);
  useLayoutEffect(() => { onChanges?.(changes); }, [changes, onChanges]);
  if (failed) return <div className="git-empty" role="alert">{t('git.failedDiff')}</div>;
  if (!diff) return <DelayedWait label={t('git.loading')}><div className="git-empty">{t('git.loading')}</div></DelayedWait>;
  if (diff.binary) return <div className="git-empty">{t('git.binary')}</div>;
  if (!output) return <div className="git-empty">{diff.truncated ? t('git.truncated') : t('git.noDiff')}</div>;
  return <>
    {note && <div className="dnote" role="note">{note}</div>}
    <div className={`dx${wrap ? ' wrap' : ''}${mode === 'side' ? ' side' : ''}`}
      ref={body}
      onClick={event => {
        if (!(event.target instanceof Element)) return;
        const button = event.target.closest<HTMLButtonElement>('button[data-gap]');
        if (!button || button.disabled) return;
        const gap = Number(button.dataset.gap);
        if (onExpand) onExpand(gap);
        else setExpanded({ diff, gaps: new Set([...(gaps ?? []), gap]) });
      }} />
    {diff.truncated && <div className="git-empty">{t('git.truncated')}</div>}
  </>;
}
