import { t } from '../../../i18n.mjs';
import { isComposingKey } from '../../../keyboard.mjs';
import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { DatabaseButton, DatabaseInput, DatabasePopover } from '../../components/WorkspaceDatabaseControls';
import { below, type PageMenuState } from '../tree/PageMenu';
import { PageTitleField } from '../PageTitleField';
import { changeAllowed, optionsAllowed, useCapabilities } from './capabilities';
import { Calendar } from './Calendar';
import { Action, EditorForm, Icon } from './controls';
import { CellValue, OptionRemoval, propertyIcon, SelectLabel } from './Properties';
import { ReorderHandle, ReorderMenu, rowReorderPatch, useTableReorder, type ReorderMenuState } from './Reorder';
import {
  clampWidth, columnWidth, displayValue, errorMessage, fields, rowTitle, viewGroups,
  type Group, type Option, type Property, type RowPatch, type Value, type ViewData, type ViewRow,
} from './model';
import { newOption, optionEdits, OptionRow } from './Options';
import type { DatabaseClient } from './queries';

type RowAction = (row: ViewRow, event: MouseEvent<HTMLButtonElement>) => void;
// 'enter' / 'escape' hand the focus back to the toolbar; 'blur' leaves it where the user clicked.
export type TitleEnd = 'enter' | 'escape' | 'blur';
/** Opens the menu of one row ("…" button and right-click). Absent where the person cannot delete rows. */
export type RowMenu = {
  open: (row: ViewRow, anchor: PageMenuState['anchor'], opener: HTMLElement | null) => void;
  /** The row whose menu is open now */
  current?: string;
};
export type LayoutProps = {
  data: ViewData;
  selected?: string;
  readOnly?: boolean;
  rowMenu?: RowMenu;
  // The row that was just added: its title is edited in place instead of asking for a name first.
  titleEdit?: string;
  finishTitle: (row: ViewRow, title: string | null, end: TitleEnd) => void;
  openRow: RowAction;
  openCell: (row: ViewRow, property: Property, anchor: HTMLButtonElement) => void;
  openProperty: (property: Property | undefined, anchor: HTMLButtonElement) => void;
  createRow: (beforeRowId?: string, cells?: Record<string, Value>) => void;
  updateRow: (row: ViewRow, patch: RowPatch) => Promise<unknown>;
  resizeColumn: (propertyId: string, width: number) => void;
  client: DatabaseClient;
  saveOptions: (property: Property & { options: Option[] }, options: Option[]) => Promise<unknown>;
  reportError: (message: string) => void;
  reorderColumn: (propertyId: string, to: number) => Promise<unknown>;
};

function visibleFields(data: ViewData) {
  const byId = new Map(fields(data.database, data.view).map(property => [property.id, property]));
  return data.columns.flatMap(id => byId.get(id) ?? []);
}

function groupingField(data: ViewData) {
  const { view } = data;
  const id = view.settings.groupBy ?? (view.kind === 'board' ? view.settings.propertyId : undefined);
  return fields(data.database, view).find(property => property.id === id);
}

function sections(data: ViewData): { label?: string; group?: Group; rows: ViewRow[] }[] {
  const property = groupingField(data);
  if (!property) return [{ rows: data.rows }];
  const rows = new Map(data.rows.map(row => [row.id, row]));
  return viewGroups(data, property).map(group => ({
    label: displayValue(property, group.value, data.relatedTitles) || t('workspacePages.properties.unset'), group,
    rows: group.rowIds.flatMap(id => rows.get(id) ?? []),
  }));
}

function RowLink({ row, open, selected, children, draggable, onDragStart, onDragEnd }: {
  row: ViewRow; open: RowAction; selected?: string; children?: ReactNode;
  draggable?: boolean; onDragStart?: React.DragEventHandler<HTMLButtonElement>; onDragEnd?: () => void;
}) {
  return <DatabaseButton className="workspace-db-row-link" aria-label={t('workspacePages.actions.openNamed', { name: rowTitle(row.title) })}
    aria-current={selected === row.id ? 'true' : undefined} onClick={event => open(row, event)}
    draggable={draggable} onDragStart={onDragStart} onDragEnd={onDragEnd}>
    <Icon name="file" /><span>{rowTitle(row.title)}</span>{children}
  </DatabaseButton>;
}

/** Right-click on a row (or the menu key on it): the same menu as its "…" button, at the pointer. */
function contextMenuOf(row: ViewRow, menu?: RowMenu) {
  if (!menu) return undefined;
  return (event: MouseEvent<HTMLElement>) => {
    const target = event.target instanceof Element ? event.target : null;
    // Inside the name being typed, the browser's own menu (copy / paste) stays
    if (target?.closest('input, textarea')) return;
    event.preventDefault();
    event.stopPropagation();
    // The button that was pressed gets the focus back when the menu closes
    menu.open(row, { x: event.clientX, y: event.clientY }, target?.closest<HTMLElement>('button') ?? null);
  };
}

function RowMore({ row, menu }: { row: ViewRow; menu?: RowMenu }) {
  if (!menu) return null;
  return <Action icon="more" className="workspace-db-row-more" label={t('workspacePages.database.rowMore', { row: rowTitle(row.title) })}
    aria-haspopup="menu" aria-expanded={menu.current === row.id}
    onClick={event => menu.open(row, below(event.currentTarget), event.currentTarget)} />;
}

function RowTitle({ edit, finish, inTable = false, readOnly = false, ...link }: Parameters<typeof RowLink>[0] & {
  edit?: string; finish: LayoutProps['finishTitle']; inTable?: boolean; readOnly?: boolean;
}) {
  const row = link.row;
  const input = (autoFocus: boolean) => <PageTitleField heading="div" compact value={row.title} label={t('workspacePages.database.rowName')}
    placeholder={t('workspacePages.actions.untitled')} autoFocus={autoFocus} readOnly={readOnly}
    inputRef={autoFocus ? node => node?.scrollIntoView({ block: 'nearest', inline: 'nearest' }) : undefined}
    onCommit={(title, end) => finish(row, title, end)} onCancel={() => finish(row, null, 'escape')} />;
  // In the table the title itself is always the place to type; the small page icon next to it opens the detail.
  if (inTable) return <div className="workspace-db-title-cell">
    {input(edit === row.id)}
    <Action icon="file" label={t('workspacePages.actions.openNamed', { name: rowTitle(row.title) })}
      aria-current={link.selected === row.id ? 'true' : undefined} onClick={event => link.open(row, event)} />
  </div>;
  return edit === row.id ? input(true) : <RowLink {...link} />;
}

function WidthHandle({ property, width, onPreview, onSave }: {
  property: Property; width: number; onPreview: (width?: number) => void; onSave: (width: number) => void;
}) {
  const drag = useRef<{ x: number; width: number }>(null);
  return <DatabaseButton className="workspace-db-resize" aria-label={t('workspacePages.properties.columnWidthValue', { property: property.name, width })}
    onKeyDown={event => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      onSave(clampWidth(width + (event.key === 'ArrowLeft' ? -1 : 1) * (event.shiftKey ? 30 : 10)));
    }}
    onPointerDown={event => {
      if (event.button !== 0) return;
      drag.current = { x: event.clientX, width };
      event.currentTarget.setPointerCapture(event.pointerId);
    }}
    onPointerMove={event => { if (drag.current) onPreview(clampWidth(drag.current.width + event.clientX - drag.current.x)); }}
    onPointerCancel={() => { drag.current = null; onPreview(); }}
    onLostPointerCapture={() => { drag.current = null; onPreview(); }}
    onPointerUp={event => {
      if (!drag.current) return;
      const next = clampWidth(drag.current.width + event.clientX - drag.current.x);
      drag.current = null;
      onPreview();
      if (next !== width) onSave(next);
    }}><span aria-hidden="true" /></DatabaseButton>;
}

function Table({ data, selected, readOnly, rowMenu, titleEdit, finishTitle, openRow, openCell, openProperty, createRow, updateRow, resizeColumn, reorderColumn }: LayoutProps) {
  const capabilities = useCapabilities();
  const properties = visibleFields(data);
  const hasTitle = properties.some(property => property.id === 'title');
  const insert = !readOnly && !data.view.settings.filters.length && !data.view.settings.sorts.length && !data.view.settings.groupBy;
  const rowsReorderable = insert;
  const columnsReorderable = !readOnly;
  const endAllowed = capabilities.rowReorderEnd !== false;
  const count = properties.length + Number(!hasTitle) + Number(!readOnly) + Number(rowsReorderable);
  const [preview, setPreview] = useState<{ id: string; width: number }>();
  const [menu, setMenu] = useState<ReorderMenuState>();
  const root = useRef<HTMLDivElement>(null);
  const idsFor = (dimension: 'row' | 'column') => dimension === 'row' ? data.rows.map(row => row.id) : data.columns;
  function move(dimension: 'row' | 'column', id: string, to: number) {
    if (dimension === 'column') void reorderColumn(id, to);
    else {
      const row = data.rows.find(item => item.id === id);
      const patch = row && rowReorderPatch(data.rows, id, to, endAllowed);
      if (row && patch) void updateRow(row, patch);
    }
  }
  function step(dimension: 'row' | 'column', id: string, key: 'first' | 'back' | 'forward' | 'last') {
    const ids = idsFor(dimension);
    const index = ids.indexOf(id);
    if (index < 0) return;
    const to = key === 'first' ? 0 : key === 'back' ? index - 1 : key === 'forward' ? index + 1 : ids.length - 1;
    if (key !== 'last' || dimension === 'column' || endAllowed) move(dimension, id, Math.max(0, Math.min(ids.length - 1, to)));
  }
  const reorder = useTableReorder({
    root, idsFor, endAllowed: dimension => dimension === 'column' || endAllowed,
    commit: move,
  });
  const menuIndex = menu ? idsFor(menu.dimension).indexOf(menu.id) : -1;
  const menuCount = menu ? idsFor(menu.dimension).length : 0;
  return <div ref={root} className="table-wrap workspace-db-scroll" role="region" aria-label={t('workspacePages.database.scrollTable')} tabIndex={0}>
    <table className="workspace-db-table" aria-label={data.view.name}>
      <colgroup>
        {rowsReorderable && <col style={{ width: 32 }} />}
        {!hasTitle && <col style={{ width: 48 }} />}
        {properties.map(property => <col key={property.id} style={{
          width: preview?.id === property.id ? preview.width : columnWidth(property.id, data.view),
        }} />)}
        {!readOnly && <col style={{ width: 'var(--hit)' }} />}
      </colgroup>
      <thead><tr>
        {rowsReorderable && <th scope="col"><span className="workspace-db-sr">{t('workspacePages.database.rowOrder')}</span></th>}
        {!hasTitle && <th scope="col"><span className="workspace-db-sr">{t('workspacePages.pages.title')}</span></th>}
        {properties.map(property => {
          const width = columnWidth(property.id, data.view);
          // The heading is always the same box as a cell (icon, then the name, from the left edge); only whether it can be pressed differs.
          return <th key={property.id} scope="col" aria-label={property.name} data-column-id={property.id} style={{ width: preview?.id === property.id ? preview.width : width }}>
            <span className="workspace-db-column-box">
              {columnsReorderable && <ReorderHandle dimension="column" id={property.id} label={property.name} menuOpen={menu?.dimension === 'column' && menu.id === property.id}
                onMenu={setMenu} onStep={step} onDragStart={reorder.start} />}
              {readOnly || (capabilities.propertyEdit === false && !(changeAllowed(capabilities) && property.id !== 'title'))
                ? <span className="workspace-db-column"><Icon name={propertyIcon(property)} />{property.name}</span>
                : <Action icon={propertyIcon(property)} label={t('workspacePages.properties.editNamed', { property: property.name })} className="workspace-db-column"
                  onClick={event => openProperty(property, event.currentTarget)}>{property.name}</Action>}
            </span>
            {!readOnly && capabilities.columnWidths !== false && <WidthHandle property={property} width={width} onPreview={value => setPreview(value === undefined ? undefined : { id: property.id, width: value })}
              onSave={value => resizeColumn(property.id, value)} />}
          </th>;
        })}
        {!readOnly && <th scope="col" className="workspace-db-add-column"><Action icon="plus" label={t('workspacePages.properties.add')}
          onClick={event => openProperty(undefined, event.currentTarget)} /></th>}
      </tr></thead>
      {sections(data).map(section => <tbody key={JSON.stringify(section.group?.value ?? null)}>
        {section.label && <tr className="workspace-db-group-heading"><th scope="rowgroup" colSpan={count}>{section.label}</th></tr>}
        {section.rows.map((row, index) => <TableRow key={row.id} row={row} count={count} insert={insert && index > 0} stripe={index % 2 === 1}
          properties={properties} hasTitle={hasTitle} selected={selected} titles={data.relatedTitles} readOnly={readOnly} rowMenu={rowMenu}
          titleEdit={titleEdit} finishTitle={finishTitle} openRow={openRow} openCell={openCell} createRow={createRow}
          reorderHandle={rowsReorderable && <ReorderHandle dimension="row" id={row.id} label={rowTitle(row.title)} menuOpen={menu?.dimension === 'row' && menu.id === row.id}
            onMenu={setMenu} onStep={step} onDragStart={reorder.start} />} />)}
      </tbody>)}
      {!readOnly && <tfoot><tr><td colSpan={count}><Action icon="plus" label={t('workspacePages.database.appendRow')}
        onClick={() => createRow()}>{t('workspacePages.pages.newPage')}</Action></td></tr></tfoot>}
    </table>
    {menu && <ReorderMenu menu={menu} index={menuIndex} count={menuCount} endAllowed={menu.dimension === 'column' || endAllowed}
      onMove={(dimension, id, to) => move(dimension, id, to)} onClose={() => setMenu(undefined)} />}
  </div>;
}

function TableRow({ row, count, insert, stripe, properties, hasTitle, selected, titles, readOnly, rowMenu, titleEdit, finishTitle, openRow, openCell, createRow, reorderHandle }: {
  row: ViewRow; count: number; insert: boolean; stripe: boolean; properties: Property[]; hasTitle: boolean;
  selected?: string; titles: Record<string, string>; reorderHandle?: ReactNode;
} & Pick<LayoutProps, 'readOnly' | 'rowMenu' | 'titleEdit' | 'finishTitle' | 'openRow' | 'openCell' | 'createRow'>) {
  return <>
    {insert && <tr className="workspace-db-insert"><td colSpan={count}>
      <Action icon="plus" label={t('workspacePages.database.insertBefore', { row: rowTitle(row.title) })} onClick={() => createRow(row.id)} />
    </td></tr>}
    <tr className="workspace-db-table-row" data-row-id={row.id} data-stripe={stripe || undefined} data-selected={selected === row.id || undefined}
      data-menu={rowMenu?.current === row.id || undefined} onContextMenu={contextMenuOf(row, rowMenu)}>
      {reorderHandle && <td className="workspace-db-row-order">{reorderHandle}</td>}
      {!hasTitle && <td><Action icon="file" label={t('workspacePages.actions.openNamed', { name: rowTitle(row.title) })} onClick={event => openRow(row, event)} /></td>}
      {properties.map(property => <td key={property.id} data-column-id={property.id}>
        {property.id === 'title' ? <RowTitle row={row} open={openRow} selected={selected} edit={titleEdit} finish={finishTitle} inTable readOnly={readOnly} /> :
          readOnly ? <CellValue property={property} cell={row.values[property.id]} titles={titles} compact /> :
          <DatabaseButton className="workspace-db-cell" data-number={typeof row.values[property.id]?.value === 'number' || undefined}
            aria-label={`${rowTitle(row.title)}、${property.name}、${row.values[property.id]?.error
            ? t('workspacePages.actions.error') : displayValue(property, row.values[property.id]?.value ?? null, titles) || t('workspacePages.properties.empty')}`}
            onClick={event => openCell(row, property, event.currentTarget)}>
            <CellValue property={property} cell={row.values[property.id]} titles={titles} compact />
          </DatabaseButton>}
      </td>)}
      {!readOnly && <td className="workspace-db-empty-cell"><RowMore row={row} menu={rowMenu} /></td>}
    </tr>
  </>;
}

function Summary({ row, data, skip }: { row: ViewRow; data: ViewData; skip?: string }) {
  const properties = visibleFields(data).filter(property => property.id !== 'title' && property.id !== skip);
  return <span className="workspace-db-summary">{properties.map(property => {
    const cell = row.values[property.id];
    return cell && (cell.value !== null || cell.error) && <span key={property.id} aria-label={property.name}>
      <CellValue property={property} cell={cell} titles={data.relatedTitles} compact />
    </span>;
  })}</span>;
}


function GroupNameInput({ option, options, onSave, onDone, onError }: {
  option: Option; options: Option[]; onSave: (options: Option[]) => Promise<unknown>; onDone: () => void; onError: (message: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState(option.label);
  const busy = useRef(false);
  useEffect(() => { input.current?.select(); }, []);
  async function finish(commit: boolean) {
    if (busy.current) return;
    const label = draft.trim();
    if (!commit || label === option.label) { onDone(); return; }
    if (!label) { onDone(); return; }
    if (options.some(item => item.id !== option.id && item.label === label)) {
      onError(t('workspacePages.properties.optionTaken', { name: label }));
      input.current?.select();
      return;
    }
    busy.current = true;
    try {
      await onSave(options.map(item => item.id === option.id ? { ...item, label } : item));
      onDone();
    } catch (error) {
      onError(errorMessage(error));
      busy.current = false;
      input.current?.focus();
    }
  }
  return <DatabaseInput ref={input} autoFocus className="workspace-db-board-rename" value={draft} maxLength={256}
    aria-label={t('workspacePages.properties.optionName')} onChange={event => setDraft(event.currentTarget.value)}
    onKeyDown={event => {
      if (event.key !== 'Enter' && event.key !== 'Escape') return;
      if (event.key === 'Escape') event.stopPropagation();
      if (isComposingKey(event.nativeEvent)) return;
      event.preventDefault();
      if (event.key === 'Enter') void finish(true);
      else { setDraft(option.label); onDone(); }
    }}
    onBlur={() => void finish(true)} />;
}

function AddStatus({ options, onSave, onClose }: {
  options: Option[]; onSave: (options: Option[]) => Promise<unknown>; onClose: () => void;
}) {
  const [label, setLabel] = useState('');
  return <EditorForm label={t('workspacePages.actions.add')} onBack={onClose} backLabel={t('workspacePages.actions.cancel')}
    disabled={!label.trim()} onSave={async () => {
    const name = label.trim();
    if (options.some(option => option.label === name)) throw new Error(t('workspacePages.properties.optionTaken', { name }));
    await onSave([...options, newOption(name)]);
    onClose();
  }}>
    <label>{t('workspacePages.properties.newOption')}
      <DatabaseInput autoFocus value={label} placeholder={t('workspacePages.properties.addOption')}
        onChange={event => setLabel(event.currentTarget.value)} /></label>
  </EditorForm>;
}

function Board({ data, selected, readOnly, rowMenu, titleEdit, finishTitle, openRow, createRow, updateRow, client, saveOptions, reportError }: LayoutProps) {
  const property = groupingField(data);
  const canMove = !readOnly && property?.kind === 'select';
  const [dragging, setDragging] = useState<ViewRow>();
  const [over, setOver] = useState<string>();
  const [moving, setMoving] = useState<string>();
  const groups = sections(data);
  const hasUnassignedGroup = groups.some(section => section.group?.value === null);
  const capabilities = useCapabilities();
  const editableOptions = !readOnly && property?.kind === 'select' && optionsAllowed(capabilities);
  const [renaming, setRenaming] = useState<string>();
  const [adding, setAdding] = useState<HTMLElement>();
  const [removing, setRemoving] = useState<{ option: Option; anchor: HTMLElement }>();
  const headers = useRef(new Map<string, HTMLElement>());
  const currentOptions = property?.kind === 'select' ? property.options : [];
  async function writeOptions(next: Option[]) {
    if (property?.kind !== 'select') return;
    try { await saveOptions(property, next); }
    catch (error) { reportError(errorMessage(error)); throw error; }
  }
  const fireOptions = (next: Option[]) => void writeOptions(next).catch(() => {});
  function drop(row: ViewRow, value: Value, before?: ViewRow) {
    setDragging(undefined);
    setOver(undefined);
    setMoving(undefined);
    if (!property || before?.id === row.id) return;
    void updateRow(row, { cells: { [property.id]: value },
      ...(before && !data.view.settings.sorts.length ? { beforeRowId: before.id } : {}) }).catch(() => {});
  }
  return <div className="workspace-db-scroll workspace-db-board" role="region" aria-label={t('workspacePages.database.scrollBoard')} tabIndex={0}>
    {groups.map(section => {
      const value = section.group?.value ?? null;
      const option = property?.kind === 'select' ? property.options.find(item => item.id === value) : undefined;
      const key = JSON.stringify(value);
      return <section key={key} aria-label={section.label ?? t('workspacePages.database.row')} className="workspace-db-board-group"
        data-drop={over === key || undefined}
        onDragOver={event => { if (dragging && canMove) { event.preventDefault(); setOver(key); } }}
        onDrop={event => { if (dragging && canMove) { event.preventDefault(); drop(dragging, value); } }}>
        <header className="workspace-db-board-header" ref={node => {
          if (!option) return;
          if (node) headers.current.set(option.id, node); else headers.current.delete(option.id);
        }}>
          <h3>{editableOptions && renaming === option?.id && option
            ? <GroupNameInput option={option} options={currentOptions} onSave={writeOptions} onDone={() => setRenaming(undefined)} onError={reportError} />
            : editableOptions && option && property?.kind === 'select'
              ? <OptionRow option={option} first={false} last={false} reorder={false} edits={optionEdits(currentOptions, fireOptions, reportError, target => {
                const anchor = headers.current.get(target.id);
                if (anchor) setRemoving({ option: target, anchor });
              })(option, currentOptions.indexOf(option))}>
                <DatabaseButton className="workspace-db-board-option" aria-label={t('workspacePages.actions.rename')} onClick={() => setRenaming(option.id)}>
                  <SelectLabel label={option.label} color={option.color ?? 'default'} icon={option.icon} />
                </DatabaseButton>
              </OptionRow>
              : <SelectLabel label={section.label ?? t('workspacePages.database.row')}
                color={property?.kind === 'select' ? option?.color ?? (value === null ? undefined : 'default') : undefined}
                icon={option?.icon} />}
            {' '}<span>{section.rows.length}</span></h3>
        </header>
        {section.rows.map(row => <div key={row.id} className="workspace-db-card" data-menu={rowMenu?.current === row.id || undefined}
          onContextMenu={contextMenuOf(row, rowMenu)}
          onDrop={event => {
            if (!dragging || !canMove) return;
            event.preventDefault();
            event.stopPropagation();
            drop(dragging, value, row);
          }}>
          <RowTitle row={row} open={openRow} selected={selected} draggable={canMove} edit={titleEdit} finish={finishTitle}
            onDragStart={event => { event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', row.id); setDragging(row); }}
            onDragEnd={() => { setDragging(undefined); setOver(undefined); }} />
          <Summary row={row} data={data} skip={property?.id} />
          {(canMove || rowMenu) && <span className="workspace-db-card-tools">
            {canMove && <Action icon="forward" label={t('workspacePages.database.moveRowToGroup', { row: rowTitle(row.title) })}
              aria-expanded={moving === row.id} onClick={() => setMoving(moving === row.id ? undefined : row.id)} />}
            <RowMore row={row} menu={rowMenu} />
          </span>}
          {moving === row.id && <div className="workspace-db-board-destinations">
            {groups.filter(item => item.group?.value !== value).map(item => (
              <DatabaseButton key={JSON.stringify(item.group?.value)} onClick={() => drop(row, item.group?.value ?? null)}>
                {t('workspacePages.database.moveToGroup', { group: item.label })}
              </DatabaseButton>
            ))}
            {value !== null && !hasUnassignedGroup && <DatabaseButton onClick={() => drop(row, null)}>{t('workspacePages.database.moveToUnset')}</DatabaseButton>}
            <DatabaseButton onClick={() => setMoving(undefined)}>{t('workspacePages.actions.cancel')}</DatabaseButton>
          </div>}
        </div>)}
        {!readOnly && <Action className="workspace-db-board-new-row" icon="plus"
          label={t('workspacePages.database.addRowTo', { group: section.label ?? t('workspacePages.views.board') })}
          onClick={() => createRow(undefined, canMove ? { [property.id]: value } : undefined)}>
          {t('workspacePages.actions.new')}
        </Action>}
      </section>;
    })}
    {editableOptions && property?.kind === 'select' && <div className="workspace-db-board-add">
      <DatabaseButton title={t('workspacePages.database.addStatus')} aria-label={t('workspacePages.database.addStatus')} onClick={event => setAdding(event.currentTarget)}>
        {t('workspacePages.database.addStatus')}
      </DatabaseButton>
    </div>}
    {editableOptions && adding && <DatabasePopover anchor={adding} label={t('workspacePages.database.addStatus')}
      onClose={restore => { setAdding(undefined); if (restore) adding.focus({ preventScroll: true }); }}>
      <AddStatus options={currentOptions} onSave={writeOptions} onClose={() => {
        setAdding(undefined);
        adding.focus({ preventScroll: true });
      }} />
    </DatabasePopover>}
    {editableOptions && removing && <DatabasePopover anchor={removing.anchor} label={t('workspacePages.properties.removeOption')}
      onClose={() => setRemoving(undefined)}>
      <OptionRemoval client={client} database={data.database} property={property} option={removing.option}
        onBack={() => setRemoving(undefined)} onConfirm={async () => {
          await writeOptions(currentOptions.filter(option => option.id !== removing.option.id));
          setRemoving(undefined);
        }} />
    </DatabasePopover>}
  </div>;
}

function List({ data, selected, readOnly, rowMenu, titleEdit, finishTitle, openRow, createRow }: LayoutProps) {
  return <div className="workspace-db-list">
    {sections(data).map(section => <section key={JSON.stringify(section.group?.value ?? null)}>
      {section.label && <h3>{section.label}</h3>}
      <ul>{section.rows.map(row => <li key={row.id} data-menu={rowMenu?.current === row.id || undefined} onContextMenu={contextMenuOf(row, rowMenu)}>
        <RowTitle row={row} open={openRow} selected={selected} edit={titleEdit} finish={finishTitle} /><Summary row={row} data={data} />
        <RowMore row={row} menu={rowMenu} />
      </li>)}</ul>
    </section>)}
    {!readOnly && <Action icon="plus" label={t('workspacePages.database.appendRow')} onClick={() => createRow()}>{t('workspacePages.pages.newPage')}</Action>}
  </div>;
}

export function ViewLayout(props: LayoutProps) {
  const Layout = { table: Table, board: Board, list: List, calendar: Calendar }[props.data.view.kind];
  return <div className="workspace-db-view-layout">
    <Layout {...props} />
  </div>;
}
