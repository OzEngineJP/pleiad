import { visibleDiffLines } from '../../line-diff-model.mjs';

export function LineDifference({ operations, translate: t }: {
  operations: Parameters<typeof visibleDiffLines>[0];
  translate: (key: string, params?: Record<string, unknown>) => string;
}) {
  return <div className="scx-lines">
    {visibleDiffLines(operations).map((row, index) => 'skip' in row
      ? <div className="skip" key={index}>{t('sessionContext.diff.same', { count: row.skip })}</div>
      : <div className={row.t === '-' ? 'del' : row.t === '+' ? 'add' : undefined} key={index}>
        <span className="g">{row.t === '-' ? '−' : row.t === '+' ? '+' : ''}</span><span>{row.s || ' '}</span>
      </div>)}
  </div>;
}
