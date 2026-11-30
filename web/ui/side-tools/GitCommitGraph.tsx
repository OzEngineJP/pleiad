import { Button } from '../components/Button';
import { ROW_H, ROW_MID, rowGeometry, lanesBelow } from '../../git-graph.mjs';
import { ToolIcon } from './ToolIcon';
import type { SideToolsTranslation } from './translations';

type GraphRef = { head: boolean; name: string; title: string; icon: 'branch' | 'tag' | 'cloud' };
type GraphRow = {
  key: string;
  subject: string;
  head?: boolean;
  count?: number;
  when?: string;
  title?: string;
  label: string;
  refs?: GraphRef[];
};

export type GitCommitGraphProps = {
  layout: Parameters<typeof rowGeometry>[0] | null;
  rows: GraphRow[];
  opened: string | null;
  clean: boolean;
  failed: boolean;
  loading: boolean;
  loadMore: string | null;
  translate: SideToolsTranslation;
};

function GraphMarks({ layout, index }: { layout: NonNullable<GitCommitGraphProps['layout']>; index: number }) {
  const { edges, x, radius, nodeClass } = rowGeometry(layout, index);
  return <svg className="g" viewBox={`0 0 44 ${ROW_H}`} aria-hidden="true">
    {edges.map(edge => <path key={`halo-${edge.index}`} className="h" data-e={edge.index} d={edge.path} />)}
    <circle className="hn" data-n={index} cx={x} cy={ROW_MID} r="6.5" />
    {edges.map(edge => <path key={edge.index} className={edge.className} data-e={edge.index} d={edge.path} strokeDasharray={edge.dash ? '3 3' : undefined} />)}
    <circle className={nodeClass} data-n={index} cx={x} cy={ROW_MID} r={radius} />
  </svg>;
}

function HistoryLoading() {
  return <div className="hist-sk">{['58%', '44%', '62%', '38%', '52%', '46%'].map((width, index) =>
    <div className="cg-row sk" aria-hidden="true" key={width}>
      <svg className="g" viewBox="0 0 44 30" aria-hidden="true">
        <path className="e l0" d={`M10 ${index === 0 ? '15' : '0'}V30`} />
        <circle className="n l0" cx="10" cy="15" r="4.3" />
      </svg>
      <span className="cg-t"><span className="history-line" style={{ width }} /></span>
      <span className="cg-tm"><span className="history-line" style={{ width: 34 }} /></span><span />
    </div>)}</div>;
}

export function GitCommitGraph({ layout, rows, opened, clean, failed, loading, loadMore, translate: t }: GitCommitGraphProps) {
  if (failed) return <div className="git-empty">{t('git.failed')}</div>;
  return <>
    {clean && <div className="git-empty" data-clean="">{t('git.emptyUncommitted')}</div>}
    <div className="cg" role="list" aria-label={t('git.graph')} aria-busy={loading || undefined}>
      {layout && rows.map((row, index) => {
        const expanded = opened === row.key;
        const groupId = `ins-${index}`;
        return <div role="listitem" key={row.key}>
          <Button className={`cg-row${row.count != null ? ' wt' : row.head ? ' headc' : ''}`} data-r={index} data-k={row.key}
            aria-expanded={expanded} aria-controls={groupId} title={row.title} aria-label={row.label}>
            <GraphMarks layout={layout} index={index} />
            <span className="cg-t">
              {row.refs?.map((ref, refIndex) => <span className={`ref${ref.head ? ' head' : ''}`} key={refIndex} title={ref.title}>
                <ToolIcon name={ref.icon} />
                <span className="rn">{ref.name}</span>
              </span>)}
              <span className="subj">{row.subject}</span>
              {row.count != null && <span className="cnt">{row.count}</span>}
            </span>
            <span className="cg-tm">{row.when}</span>
            <span className="chev"><ToolIcon name="chevron" /></span>
          </Button>
          <div className={`fold${expanded ? '' : ' shut'}`} id={groupId} role="group" aria-label={t('git.boxLabel', { name: row.subject })} inert={!expanded}>
            <div><div className="ins">
              <div className="ins-l" aria-hidden="true"><svg className="g">
                {lanesBelow(layout, index).map(line => <line className={`e${line.lane === 0 ? ' l0' : ''}`} data-e={line.edge} x1={line.x} x2={line.x}
                  y1="0" y2="100%" strokeDasharray={line.dash ? '3 3' : undefined} key={line.edge} />)}
              </svg></div>
              <div className="ins-b" />
            </div></div>
          </div>
        </div>;
      })}
      {loadMore && <div className="cg-more-row"><Button className="btn btn-quiet" data-more="">{loadMore}</Button></div>}
      {loading && <HistoryLoading />}
    </div>
  </>;
}
