import { Button, Input } from '../../components/Controls';
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Icon } from '../Icon';
import type { Block } from '../model';

export function MarkdownTable({ attrs, write }: { attrs: NonNullable<Block['attrs']>; write: (attrs: Block['attrs']) => void }) {
  const { header = [], rows = [], align = [] } = attrs;
  const [draft, setDraft] = useState<{ header: string[]; rows: string[][] } | null>(null);
  const table = draft ?? { header, rows };
  const rowRefs = useRef(new Map<string, HTMLInputElement>());
  const [focusRow, setFocusRow] = useState<number>();
  useEffect(() => {
    if (draft && JSON.stringify(draft) === JSON.stringify({ header, rows })) setDraft(null);
  }, [draft, header, rows]);
  useLayoutEffect(() => {
    if (focusRow === undefined) return;
    rowRefs.current.get(`${focusRow}-0`)?.focus();
    setFocusRow(undefined);
  }, [focusRow]);

  // Keep rapid edits to different cells together until the latest values are read back.
  function patch(next: typeof table) {
    setDraft(next);
    write(next);
  }

  function cell(column: number, value: string, row?: number) {
    const label = row === undefined ? `列 ${column + 1} の見出し` : `${row + 1} 行 ${column + 1} 列`;
    return <Input aria-label={label} value={value} ref={input => {
      const key = `${row}-${column}`;
      if (input) rowRefs.current.set(key, input); else rowRefs.current.delete(key);
    }} onChange={event => {
      const text = event.target.value;
      patch(row === undefined
        ? { ...table, header: table.header.map((current, index) => index === column ? text : current) }
        : { ...table, rows: table.rows.map((cells, rowIndex) => rowIndex === row
          ? cells.map((current, index) => index === column ? text : current) : cells) });
    }} onKeyDown={event => {
      if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
        event.preventDefault();
        const target = rowRefs.current.get(`${row === undefined ? 0 : row + 1}-${column}`);
        if (target) target.focus();
        else add(table.rows.length);
      }
    }} />;
  }

  function add(at: number) {
    patch({ ...table, rows: [...table.rows.slice(0, at), table.header.map(() => ''), ...table.rows.slice(at)] });
    setFocusRow(at);
  }

  function gap(at: number) {
    return <tr className="wp-table-gap"><td colSpan={Math.max(1, header.length)}>
      <Button type="button" aria-label={at === table.rows.length ? '表の末尾に行を追加' : `表の ${at + 1} 行目の前に行を挿入`}
        className="wp-insert" onClick={() => add(at)}><Icon name="plus" /></Button>
    </td></tr>;
  }

  return <div className="cell-plates wp-markdown-table">
    <table aria-label="Markdown の表">
      <thead><tr>{table.header.map((text, column) => <th key={column} scope="col" data-align={align[column]}>{cell(column, text)}</th>)}</tr></thead>
      <tbody>
        {table.rows.map((row, index) => <Fragment key={index}>{gap(index)}
          <tr>{row.map((text, column) => <td key={column} data-align={align[column]}>{cell(column, text, index)}</td>)}</tr>
        </Fragment>)}
        {gap(table.rows.length)}
      </tbody>
    </table>
  </div>;
}
