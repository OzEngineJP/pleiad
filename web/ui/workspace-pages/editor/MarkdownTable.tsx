import { t } from '../../../i18n.mjs';
import { Button, Input } from '../../components/Controls';
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Icon } from '../Icon';
import type { Block } from '../model';

export function MarkdownTable({ attrs, write, frozen }: { frozen?: boolean; attrs: NonNullable<Block['attrs']>; write?: (attrs: Block['attrs']) => void }) {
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
    write?.(next);
  }

  function cell(column: number, value: string, row?: number) {
    if (!write && !frozen) return value;
    const label = row === undefined ? t('workspacePages.editor.columnHeading', { column: column + 1 }) : t('workspacePages.editor.tableCell', { row: row + 1, column: column + 1 });
    return <Input readOnly={frozen} aria-label={label} value={value} ref={input => {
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
      <Button type="button" aria-label={at === table.rows.length ? t('workspacePages.editor.addTableRow') : t('workspacePages.editor.insertTableRow', { row: at + 1 })}
        className="wp-insert" onClick={() => add(at)}><Icon name="plus" /></Button>
    </td></tr>;
  }

  // 行の間の「＋」の行が tbody の子に混ざるので、縞は :nth-child ではなく印（data-stripe）で付ける
  return <div className="table-wrap wp-markdown-table" inert={frozen}>
    <table aria-label={t('workspacePages.editor.markdownTable')}>
      <thead><tr>{table.header.map((text, column) => <th key={column} scope="col" data-align={align[column]}>{cell(column, text)}</th>)}</tr></thead>
      <tbody>
        {table.rows.map((row, index) => <Fragment key={index}>{(write || frozen) && gap(index)}
          <tr data-stripe={index % 2 === 1 || undefined}>{row.map((text, column) => <td key={column} data-align={align[column]}>{cell(column, text, index)}</td>)}</tr>
        </Fragment>)}
        {(write || frozen) && gap(table.rows.length)}
      </tbody>
    </table>
  </div>;
}
