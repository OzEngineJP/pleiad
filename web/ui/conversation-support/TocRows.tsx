import { Fragment } from 'react';
import { Button } from '../components/Button';

export type TocPiece = string | { text: string; className: string };
export type TocRow = {
  id: number;
  kind: 'user' | 'answer' | 'tool';
  turn: number;
  at: string;
  title: string;
  pieces: TocPiece[];
};

export function TocRows({ rows, empty }: { rows: TocRow[]; empty: string }) {
  return rows.length ? rows.map(row => <Button key={row.id} className={`toc-row k-${row.kind}`}
    data-id={row.id} data-turn={row.kind === 'user' ? row.turn : undefined} title={row.title}>
    <span className="toc-excerpt">{row.pieces.map((part, index) => <Fragment key={index}>
      {typeof part === 'string' ? part : part.className === 'searchhit'
        ? <b className={part.className}>{part.text}</b>
        : <span className={part.className}>{part.text}</span>}
    </Fragment>)}</span><small>{row.at}</small>
  </Button>) : <p className="toc-empty">{empty}</p>;
}
