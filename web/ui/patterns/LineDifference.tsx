import { t } from '../../i18n.mjs';
import { lineDiff, visibleDiffLines } from '../../line-diff-model.mjs';

export type LineDifferenceProps = {
  operations: ReturnType<typeof lineDiff>;
  translate?: (key: string, params?: Record<string, unknown>) => string;
};

export function LineDifferenceRows({ operations, translate = t }: LineDifferenceProps) {
  return visibleDiffLines(operations).map((row, index) =>
    'skip' in row
      ? <div className="skip" key={index}>{translate('sessionContext.diff.same', { count: row.skip })}</div>
      : <div className={row.t === '-' ? 'del' : row.t === '+' ? 'add' : undefined} key={index}>
        <span className="g">{row.t === '-' ? '−' : row.t === '+' ? '+' : ''}</span><span>{row.s || ' '}</span>
      </div>);
}

export function LineDifference(props: LineDifferenceProps) {
  return <div className="scx-lines"><LineDifferenceRows {...props} /></div>;
}
