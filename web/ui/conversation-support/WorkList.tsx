import { useLayoutEffect, useRef, type CSSProperties } from 'react';
import { Button } from '../components/Button';
import './work-list.css';

export type ModelParts = {
  model: string; effort: string; account: string; full: string; keep: string; short: boolean;
};

/** 一覧・見出しで共有する「モデル · 思考の強さ · アカウント」の描画。狭い一覧ではモデル名だけを縮める */
export function ModelLabel({ parts }: { parts: ModelParts }) {
  if (!parts.model) {
    return <span className="bg-model-text" title={parts.full}><span className="bg-model-keep">{parts.keep}</span></span>;
  }
  return <span className="bg-model-text" title={parts.full}>
    <span className={`bg-model-name${parts.short ? ' short' : ''}`}>{parts.model}</span>
    {parts.keep && <span className="bg-model-keep">{` · ${parts.keep}`}</span>}
  </span>;
}

type WorkRow = {
  key: string; depth: number; title: string; command: boolean; elapsed: string;
  details: { text: string; className?: string; model?: ModelParts }[];
  mark: Node | null; logo: Node | null; host: Node | null;
};
type Group = { id: string; name: string; logo?: Node | null; rows: WorkRow[]; more?: string };
export type WorkListProps = {
  groups: Group[]; selected: string | null; empty: string;
  select: (key: string) => void; showMore: () => void;
};

function Decoration({ node }: { node: Node }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    ref.current!.append(node);
    return () => { node.parentNode?.removeChild(node); };
  }, [node]);
  return <span className="work-row-decoration" ref={ref} />;
}

export function WorkList({ groups, selected, empty, select, showMore }: WorkListProps) {
  return groups.length ? groups.map(group => <div key={group.id} className="work-list-group">
    <div className={`bg-group${group.logo ? ' bg-bot' : ''}`}>
      {group.logo && <Decoration node={group.logo} />}<span>{group.name}</span>
    </div>
    {group.rows.map(row => <Button key={row.key} className={`bg-row${row.depth ? ' sub' : ''}`} data-key={row.key}
      style={{ '--bg-depth': row.depth } as CSSProperties} aria-current={row.key === selected ? true : undefined}
      onClick={() => select(row.key)}>
      {row.mark ? <Decoration node={row.mark} /> : <span className="bg-nomark" />}
      <span className={`bg-row-title${row.command ? ' mono' : ''}`}>
        {row.logo && <Decoration node={row.logo} />}{row.host && <Decoration node={row.host} />}
        <span className="bg-row-name">{row.title}</span>
      </span>
      <span className="bg-row-time">{row.elapsed}</span>
      <span className={`bg-row-meta${row.command ? '' : ' wrap'}`}>{row.details.map(({ text, className, model }, detail) =>
        <span key={detail} className={className}>{model ? <ModelLabel parts={model} /> : text}</span>)}</span>
    </Button>)}
    {group.more && <Button className="btn bg-more" onClick={showMore}>{group.more}</Button>}
  </div>) : <div className="bg-empty">{empty}</div>;
}
