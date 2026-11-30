import { Fragment, useLayoutEffect, useState, type ReactNode } from 'react';
import type { diffHTML } from '../../git-diff.mjs';
import { buildItems, gapSection, pairRows, type DiffRow, type GitDiff } from '../../git-diff-model.mjs';
import { ToolIcon } from './ToolIcon';
import { Button } from '../components/Button';
import { DelayedWait } from '../components/DelayedWait';
import { untranslated, type SideToolsTranslation } from './translations';

export type GitDiffContentProps = {
  diff?: GitDiff | null;
  failed?: boolean;
  mode?: 'inline' | 'side';
  wrap?: boolean;
  note?: string;
  open?: Set<number>;
  onExpand?: (gap: number) => void;
  onChanges?: (changes: number) => void;
  formatDiff?: typeof diffHTML;
  translate?: SideToolsTranslation;
};

function Code({ row }: { row: DiffRow }) {
  const { s, w } = row;
  return <span className="code">{w && w[1] > w[0]
    ? <>{s.slice(0, w[0])}<span className="wd">{s.slice(w[0], w[1])}</span>{s.slice(w[1])}</>
    : s}</span>;
}

const sign = (row: DiffRow) => row.t === 'a' ? '+' : row.t === 'd' ? '−' : ' ';

function InlineRow({ row, change }: { row: DiffRow; change?: number }) {
  return <div className={`dl ${row.t}`} data-ch={change}>
    <span className="ln o">{row.o}</span><span className="ln n">{row.n}</span>
    <span className="sg">{sign(row)}</span><Code row={row} />
  </div>;
}

function HalfRow({ row, side, change }: { row?: DiffRow; side: 'left' | 'right'; change?: number }) {
  return row ? <div className={`hc ${row.t}`} data-ch={change}>
    <span className="ln">{side === 'left' ? row.o : row.n}</span><span className="sg">{sign(row)}</span><Code row={row} />
  </div> : <div className="hc f" data-ch={change} aria-hidden="true"><span className="ln" /><span className="sg" /><span className="code"> </span></div>;
}

function diffRows(diff: GitDiff, mode: 'inline' | 'side', gaps: Set<number> | undefined, expand: (gap: number) => void, t: SideToolsTranslation) {
  let changes = 0, gapCount = 0;
  function rowsOf(rows: DiffRow[]) {
    let context = true;
    const changeOf = (row: DiffRow) => {
      const start = context && row.t !== 'c';
      context = row.t === 'c';
      return start ? changes++ : undefined;
    };
    return mode === 'side' ? pairRows(rows).map(([left, right], index) =>
      <Fragment key={index}><HalfRow row={left} side="left" change={changeOf((left ?? right)!)} /><HalfRow row={right} side="right" /></Fragment>)
      : rows.map((row, index) => <InlineRow key={index} row={row} change={changeOf(row)} />);
  }
  const rows: ReactNode[] = buildItems(diff).map((item, index) => {
    if (!item.gap) return <Fragment key={index}>{rowsOf(item.rows)}</Fragment>;
    const gap = gapCount++;
    const after = diff.after;
    if (after && gaps?.has(gap)) {
      const rows = Array.from({ length: item.to - item.from + 1 }, (_, offset): DiffRow => {
        const n = item.from + offset;
        return { t: 'c', s: after[n - 1] ?? '', o: n + item.delta, n };
      });
      return <div className="dgap-lines" key={index}>{rowsOf(rows)}</div>;
    }
    const section = gapSection(item, after);
    return <Button key={index} className="dgap" data-gap={gap} disabled={!after} aria-expanded={false}
      title={t('git.gapOpen')} onClick={() => expand(gap)}>
      <span><ToolIcon name="gap" />
        {t('git.gapLines', { count: item.to - item.from + 1 })}{section && <> · <code>{section}</code></>}</span>
    </Button>;
  });
  return { rows: <div className={mode === 'side' ? 'sbs' : 'din'}>{rows}</div>, changes };
}

export function GitDiffContent({ diff, failed, mode = 'inline', wrap, note, open, onExpand, onChanges, translate: t = untranslated }: GitDiffContentProps) {
  const [expanded, setExpanded] = useState<{ diff: GitDiffContentProps['diff']; gaps: Set<number> }>();
  const gaps = open ?? (expanded?.diff === diff ? expanded?.gaps : undefined);
  const expand = (gap: number) => {
    if (onExpand) onExpand(gap);
    else setExpanded({ diff, gaps: new Set([...(gaps ?? []), gap]) });
  };
  const show = !failed && diff?.hunks?.length && !diff.binary;
  const output = show ? diffRows(diff, mode, gaps, expand, t) : null;
  const changes = output?.changes ?? 0;
  useLayoutEffect(() => { onChanges?.(changes); }, [changes, onChanges]);
  if (failed) return <div className="git-empty" role="alert">{t('git.failedDiff')}</div>;
  if (!diff) return <DelayedWait label={t('git.loading')}><div className="git-empty">{t('git.loading')}</div></DelayedWait>;
  if (diff.binary) return <div className="git-empty">{t('git.binary')}</div>;
  if (!show) return <div className="git-empty">{diff.truncated ? t('git.truncated') : t('git.noDiff')}</div>;
  return <>
    {note && <div className="dnote" role="note">{note}</div>}
    <div className={`dx${wrap ? ' wrap' : ''}${mode === 'side' ? ' side' : ''}`}>{output?.rows}</div>
    {diff.truncated && <div className="git-empty">{t('git.truncated')}</div>}
  </>;
}
