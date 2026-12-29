import { t } from '../../../i18n.mjs';
import { isComposingKey } from '../../../keyboard.mjs';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type MouseEvent, type ReactNode } from 'react';
import { reducedMotion } from '../../../motion.mjs';
import { DatabaseButton, DatabaseInput, DatabasePopover } from '../../components/WorkspaceDatabaseControls';
import { Checkbox } from '../../components/Checkbox';
import { Menu } from '../../components/Menu';
import { below, type PageMenuState } from '../tree/PageMenu';
import { PageTitleField } from '../PageTitleField';
import { changeAllowed, useCapabilities } from './capabilities';
import { Calendar } from './Calendar';
import { Action, EditorForm, Icon } from './controls';
import { CellValue, OptionRemoval, PropertyCell, propertyIcon, SelectLabel } from './Properties';
import { ReorderHandle, ReorderMenu, rowReorderPatch, useTableReorder, type ReorderMenuState } from './Reorder';
import {
  clampWidth, columnWidth, displayValue, errorMessage, fields, isComputed, propertyNames, rowTitle, viewGroups,
  type Group, type Option, type Property, type RowPatch, type Value, type ViewData, type ViewRow,
} from './model';
import { newOption, optionEdits, OptionRow } from './Options';
import { buildTree, flatten, parentOf, progressOf, statusField, subItemsField, type Progress, type TreeNode } from './hierarchy';
import { draftCell, type DatabaseClient } from './queries';

type RowAction = (row: ViewRow, event: MouseEvent<HTMLElement>) => void;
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
  openProperty: (property: Property | undefined, anchor: HTMLButtonElement, initialKind?: Property['kind']) => void;
  createRow: (beforeRowId?: string, cells?: Record<string, Value>) => void;
  updateRow: (row: ViewRow, patch: RowPatch) => Promise<unknown>;
  resizeColumn: (propertyId: string, width: number) => void;
  client: DatabaseClient;
  saveOptions: (property: Property & { options: Option[] }, options: Option[]) => Promise<unknown>;
  reportError: (message: string) => void;
  reorderColumn: (propertyId: string, to: number) => Promise<unknown>;
  columnOps?: {
    hide: (property: Property) => void; remove: (property: Property) => void;
    // insert / add resolve with the id of the new column (undefined when it could not be saved)
    insert: (property: Property, direction: 'left' | 'right') => Promise<string | undefined>;
    sort: (property: Property, direction: 'asc' | 'desc') => void; filter: (anchor: HTMLElement) => void;
    add: (kind: Property['kind']) => Promise<string | undefined>;
    rename: (property: Property, name: string) => void;
  };
  /** What the ⠿ menu of a table row does besides moving it */
  rowOps?: {
    remove: (row: ViewRow) => void; canRemove: boolean;
    /** Adds a copy right before `next` (at the end when absent) */
    duplicate: (row: ViewRow, next?: ViewRow) => void;
    /** Copies the row page's link (absent where the host cannot make one) */
    copyLink?: (row: ViewRow) => void;
  };
  /** The rows in the order they are on screen (groups, then the tree; closed parents' children skipped). Reported as the layout changes. */
  onOrder?: (ids: string[] | undefined) => void;
};

/** The kinds the "＋" menu and the 種類 submenu make at once; the rest are set up in the column editor. */
const quickKinds: Property['kind'][] = ['text', 'number', 'select', 'multi_select', 'date', 'boolean', 'person', 'url', 'email', 'phone'];
const setupKinds: Property['kind'][] = ['relation', 'rollup', 'formula'];
/** The kinds with settings the header menu cannot hold: what a relation, rollup or formula reads, and the options (with their colours and the check before a used one goes) of a select */
const settingsKinds: Property['kind'][] = [...setupKinds, 'select', 'multi_select'];

function useReportOrder(onOrder: LayoutProps['onOrder'], ids: string[]) {
  const key = JSON.stringify(ids);
  useEffect(() => {
    onOrder?.(JSON.parse(key) as string[]);
    return () => onOrder?.(undefined);
  }, [key, onOrder]);
}

function visibleFields(data: ViewData) {
  const byId = new Map(fields(data.database, data.view).map(property => [property.id, property]));
  return data.columns.flatMap(id => byId.get(id) ?? []);
}

/** The column the rows are grouped by: a board's columns, else the view's grouping (on a board, the grouping makes lanes) */
function groupingField(data: ViewData) {
  const { view } = data;
  const id = view.kind === 'board' ? view.settings.propertyId : view.settings.groupBy;
  return fields(data.database, view).find(property => property.id === id);
}

/** Which parent rows are closed (their sub-items hidden). Opening and closing stays on this screen only. */
function useClosed() {
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const toggle = (id: string, open?: boolean) => setClosed(current => {
    const next = new Set(current);
    if (open ?? next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  return { closed, toggle };
}

/** Closed groups are remembered for each database view in this browser. */
function useClosedGroups(data: ViewData) {
  const key = `pleiad-db-groups:${data.database.id}:${data.view.id}`;
  const [changes, setChanges] = useState(new Map<string, boolean>());
  const legacy = useMemo(() => {
    try { return new Set<string>(JSON.parse(localStorage.getItem(key) ?? '[]')); }
    catch { return new Set<string>(); }
  }, [key]);
  const has = (id: string) => {
    const stored = changes.get(key + ':' + id);
    if (stored !== undefined) return stored;
    try {
      const value = localStorage.getItem(key + ':' + id);
      return value === null ? legacy.has(id) : value === '1';
    } catch { return legacy.has(id); }
  };
  const toggle = (id: string) => {
    const next = !has(id);
    try { localStorage.setItem(key + ':' + id, next ? '1' : '0'); } catch { /* storage unavailable */ }
    setChanges(current => new Map(current).set(key + ':' + id, next));
  };
  const closed = { has };
  return { closed, toggle };
}

function GroupHeading({ label, count, open, toggle }: { label: string; count: number; open: boolean; toggle: () => void }) {
  return <DatabaseButton className="workspace-db-group-toggle" aria-expanded={open}
    title={open ? t('workspacePages.database.collapseGroup', { group: label }) : t('workspacePages.database.expandGroup', { group: label })}
    onClick={toggle}>
    <Icon name="chevron" /><span className="workspace-db-group-name">{label}</span><span className="workspace-db-group-count">{count}</span>
  </DatabaseButton>;
}

/** How a row sits in the tree of sub-items: its depth, whether it has children and is open, and how many of them are done */
type TreeInfo = {
  level: number; children: number; open: boolean; toggle: () => void; progress?: Progress;
  /** Adds an empty sub-item under the row. Absent where rows cannot be added. */
  addChild?: () => void;
};

function treeInfo(data: ViewData, node: TreeNode, closed: ReturnType<typeof useClosed>, readOnly: boolean | undefined,
  createRow: LayoutProps['createRow']): TreeInfo | undefined {
  const sub = subItemsField(data);
  if (!sub) return undefined;
  const id = node.row.id;
  const status = statusField(data.database, data.view);
  return {
    level: node.level, children: node.children.length, open: !closed.closed.has(id), toggle: () => closed.toggle(id),
    progress: node.children.length ? progressOf(node.children.map(child => child.row), status) : undefined,
    addChild: readOnly ? undefined : () => { closed.toggle(id, true); createRow(undefined, { [sub.id]: [id] }); },
  };
}

/** The rows of a section in the order they are drawn: nested under their parents when the view has sub-items */
function treeRows(data: ViewData, rows: ViewRow[], closed: ReadonlySet<string>): TreeNode[] {
  const sub = subItemsField(data);
  return sub ? flatten(buildTree(rows, sub.id), closed) : rows.map(row => ({ row, level: 0, children: [] }));
}

/** "3/5": how many of the sub-items are done, or only their number when the database has no status column */
export function ProgressCount({ progress }: { progress: Progress }) {
  return <span className="workspace-db-progress" aria-label={progress.counted
    ? t('workspacePages.database.progress', { done: progress.done, total: progress.total })
    : t('workspacePages.database.childCount', { count: progress.total })}>
    {progress.counted ? `${progress.done}/${progress.total}` : progress.total}
  </span>;
}

const toggleLabel = (open: boolean, row: string) =>
  open ? t('workspacePages.database.collapseRow', { row }) : t('workspacePages.database.expandRow', { row });

/** The indent and the open / close button in front of a row's title */
function TreeLead({ tree, title }: { tree: TreeInfo; title: string }) {
  return <>
    <span className="workspace-db-indent" style={{ '--level': tree.level } as CSSProperties} />
    {tree.children ? <DatabaseButton className="workspace-db-chevron" aria-expanded={tree.open}
      aria-label={toggleLabel(tree.open, rowTitle(title))}
      title={toggleLabel(tree.open, rowTitle(title))}
      onClick={tree.toggle}><Icon name="chevron" /></DatabaseButton> : <span className="workspace-db-chevron-space" />}
  </>;
}

/** The actions shown on a row while it is pointed at or focused: add a sub-item, open the row */
function RowActions({ row, tree, open, selected }: { row: ViewRow; tree?: TreeInfo; open?: RowAction; selected?: string }) {
  if (!tree?.addChild && !open) return null;
  return <span className="workspace-db-row-actions">
    {tree?.addChild && <Action icon="plus" label={t('workspacePages.database.addSubItem', { row: rowTitle(row.title) })} onClick={tree.addChild} />}
    {open && <Action icon="open" label={t('workspacePages.actions.openNamed', { name: rowTitle(row.title) })}
      aria-current={selected === row.id ? 'true' : undefined} onClick={event => open(row, event)}>
      <span className="workspace-db-row-action-text">{t('workspacePages.database.open')}</span>
    </Action>}
  </span>;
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
    <span>{rowTitle(row.title)}</span>{children}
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

// A screen without hover (touch) has no "pointed at" row to show "開く" on, so there the title opens the row
const touchQuery = '(hover: none)';
function subscribeTouch(listener: () => void) {
  const media = matchMedia(touchQuery);
  media.addEventListener('change', listener);
  return () => media.removeEventListener('change', listener);
}
const touchSnapshot = () => matchMedia(touchQuery).matches;

function RowTitle({ client, edit, finish, inTable = false, readOnly = false, tree, ...link }: Parameters<typeof RowLink>[0] & {
  client?: DatabaseClient; edit?: string; finish: LayoutProps['finishTitle']; inTable?: boolean; readOnly?: boolean; tree?: TreeInfo;
}) {
  const row = link.row;
  const input = (autoFocus: boolean) => <PageTitleField heading="div" compact value={row.title} label={t('workspacePages.database.rowName')}
    placeholder={t('workspacePages.actions.untitled')} autoFocus={autoFocus} readOnly={readOnly}
    inputRef={autoFocus ? node => node?.scrollIntoView({ block: 'nearest', inline: 'nearest' }) : undefined}
    onDraft={title => draftCell(client, row, title === null || title.trim() === row.title ? null : { title: title.trim() })}
    onCommit={(title, end) => finish(row, title, end)} onCancel={() => finish(row, null, 'escape')} />;
  const touch = useSyncExternalStore(subscribeTouch, touchSnapshot);
  // In the table the title itself is the place to type; "開く", shown while the row is pointed at, opens the detail.
  // On touch the title opens the detail instead (its title is typed there), and a new row's title is still typed in place.
  if (inTable) return <div className="workspace-db-title-cell">
    {tree && <TreeLead tree={tree} title={row.title} />}
    {touch && edit !== row.id ? <RowLink {...link} /> : input(edit === row.id)}
    {tree?.progress && <ProgressCount progress={tree.progress} />}
    {!touch && edit !== row.id && <RowActions row={row} tree={tree} open={link.open} selected={link.selected} />}
  </div>;
  return edit === row.id ? input(true) : <RowLink {...link} />;
}

/** How long a removed column or row keeps shrinking before it leaves the table (200ms in database.css; this only clears it) */
const COLLAPSE_MS = 220;

/**
 * A column or row that leaves the table (deleted) shrinks to nothing instead of vanishing, and one that comes back
 * (undone) grows again. Only within the same view and settings: switching views or filters just swaps the rows.
 */
function useCollapse<T extends { id: string }>(items: T[], scope: string) {
  const previous = useRef({ scope, items });
  const gone = useRef(new Set<string>());
  const [leaving, setLeaving] = useState<{ item: T; index: number }[]>([]);
  const [entering, setEntering] = useState<string[]>([]);
  useLayoutEffect(() => {
    const before = previous.current;
    previous.current = { scope, items };
    if (before.scope !== scope) {
      gone.current.clear();
      setLeaving(current => current.length ? [] : current);
      setEntering(current => current.length ? [] : current);
      return;
    }
    if (reducedMotion()) return;
    const ids = new Set(items.map(item => item.id));
    const removed = before.items.map((item, index) => ({ item, index })).filter(entry => !ids.has(entry.item.id));
    const added = items.filter(item => gone.current.has(item.id) && !before.items.some(old => old.id === item.id)).map(item => item.id);
    for (const entry of removed) gone.current.add(entry.item.id);
    for (const id of added) gone.current.delete(id);
    if (removed.length) setLeaving(current => [...current.filter(entry => !ids.has(entry.item.id)), ...removed]);
    else setLeaving(current => current.some(entry => ids.has(entry.item.id)) ? current.filter(entry => !ids.has(entry.item.id)) : current);
    if (added.length) setEntering(added);
  }, [items, scope]);
  useEffect(() => {
    if (!leaving.length && !entering.length) return;
    const timer = setTimeout(() => { setLeaving([]); setEntering([]); }, COLLAPSE_MS);
    return () => clearTimeout(timer);
  }, [leaving, entering]);
  return { leaving, entering: new Set(entering) };
}

/** The list with the shrinking ones put back where they were */
function withLeaving<T extends { id: string }, N>(nodes: N[], idOf: (node: N) => string, leaving: { item: T; index: number }[], make: (item: T) => N): N[] {
  const list = [...nodes];
  const present = new Set(list.map(idOf));
  for (const entry of [...leaving].sort((a, b) => a.index - b.index)) {
    if (!present.has(entry.item.id)) list.splice(Math.min(entry.index, list.length), 0, make(entry.item));
  }
  return list;
}

function WidthHandle({ property, width, active, onPreview, onSave }: {
  property: Property; width: number; active?: boolean; onPreview: (width?: number) => void; onSave: (width: number) => void;
}) {
  const drag = useRef<{ x: number; width: number }>(null);
  return <DatabaseButton className="workspace-db-resize" data-active={active || undefined} aria-label={t('workspacePages.properties.columnWidthValue', { property: property.name, width })}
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

function Table({ client, onOrder, data, selected, readOnly, titleEdit, finishTitle, openRow, openCell, openProperty, createRow, updateRow, resizeColumn, reorderColumn, columnOps, rowOps }: LayoutProps) {
  const capabilities = useCapabilities();
  const properties = visibleFields(data);
  const hasTitle = properties.some(property => property.id === 'title');
  const closed = useClosed();
  const groupsClosed = useClosedGroups(data);
  useReportOrder(onOrder, sections(data).flatMap(section => treeRows(data, section.rows, closed.closed).map(node => node.row.id)));
  // Inserting between rows and moving rows by hand keep to a flat list: with sub-items the order is the parents'
  const insert = !readOnly && !subItemsField(data) && !data.view.settings.filters.length && !data.view.settings.sorts.length && !data.view.settings.groupBy;
  const rowsReorderable = insert;
  const columnsReorderable = !readOnly;
  const endAllowed = capabilities.rowReorderEnd !== false;
  // The ⠿ handle of every row opens the row's menu; dragging it reorders only where the order can be changed by hand
  const rowHandle = !readOnly;
  // A host that limits the kinds of columns (Plus) offers only those
  const kindsOf = (list: Property['kind'][]) => capabilities.propertyKinds ? list.filter(kind => capabilities.propertyKinds?.includes(kind)) : list;
  // Deleted columns and rows shrink away, restored ones grow back (see useCollapse)
  const rowMotion = useCollapse(data.rows, `${data.view.id}\n${JSON.stringify(data.view.settings)}`);
  const columnMotion = useCollapse(properties, data.view.id);
  const columns = withLeaving(properties, property => property.id, columnMotion.leaving, property => property);
  const columnState: Record<string, 'leaving' | 'entering'> = {};
  for (const entry of columnMotion.leaving) if (!properties.some(property => property.id === entry.item.id)) columnState[entry.item.id] = 'leaving';
  for (const id of columnMotion.entering) columnState[id] = 'entering';
  const liveRows = new Set(data.rows.map(row => row.id));
  const count = columns.length + Number(!hasTitle) + Number(!readOnly) + Number(rowHandle);
  const table = useRef<HTMLTableElement>(null);
  const [preview, setPreview] = useState<{ id: string; width: number; height: number }>();
  const [menu, setMenu] = useState<ReorderMenuState>();
  const [columnMenu, setColumnMenu] = useState<{ property: Property; anchor: { x: number; y: number; alignRight?: boolean }; opener: HTMLElement }>();
  const [addMenu, setAddMenu] = useState<{ anchor: { x: number; y: number; alignRight?: boolean }; opener: HTMLElement }>();
  const [rowMenuOf, setRowMenuOf] = useState<{ row: ViewRow; anchor: PageMenuState['anchor']; opener: HTMLElement | null }>();
  const root = useRef<HTMLDivElement>(null);
  const headers = useRef(new Map<string, HTMLButtonElement>());
  // A column that was just made: its menu opens (name selected) as soon as the header exists
  const [fresh, setFresh] = useState<string>();
  const openNewColumn = (id: string | undefined) => setFresh(id);
  useEffect(() => {
    const button = fresh && headers.current.get(fresh);
    if (!button) return;
    setFresh(undefined);
    button.click();
  }, [fresh, properties]);
  // The cells of the grid, by row and column, for moving between them with the keys
  const cells = useRef(new Map<string, HTMLElement>());
  const cellKey = (rowId: string, propertyId: string) => `${rowId}\n${propertyId}`;
  const rowOrder = sections(data).flatMap(section => treeRows(data, section.rows, closed.closed).map(node => node.row.id));
  const grid: Grid = {
    register: (rowId, propertyId, element) => {
      if (element) cells.current.set(cellKey(rowId, propertyId), element); else cells.current.delete(cellKey(rowId, propertyId));
    },
    focus: (rowId, propertyId) => cells.current.get(cellKey(rowId, propertyId))?.focus(),
    move: (rowId, propertyId, rows, columns) => {
      if (rows) {
        const next = rowOrder[rowOrder.indexOf(rowId) + rows];
        if (next) cells.current.get(cellKey(next, propertyId))?.focus();
        return;
      }
      const ids = properties.map(property => property.id);
      for (let index = ids.indexOf(propertyId) + columns; index >= 0 && index < ids.length; index += columns) {
        const target = cells.current.get(cellKey(rowId, ids[index]));
        if (target) { target.focus(); return; }
      }
    },
  };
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
  const shownWidth = (property: Property) => {
    const width = preview?.id === property.id ? preview.width : columnWidth(property.id, data.view);
    // The title of a tree keeps room for its indent, chevron and progress (--workspace-db-title-min: 300px, 244px below 700px)
    return property.id === 'title' ? `max(var(--workspace-db-title-min, 0px), ${width}px)` : width;
  };
  // The sticky title column covers the left of the scroller: what is scrolled to (focus, a click) must stop to its right
  const titleProperty = properties.find(property => property.id === 'title');
  return <div ref={root} className="table-wrap workspace-db-scroll" role="region" aria-label={t('workspacePages.database.scrollTable')} tabIndex={0}
    style={titleProperty ? { '--db-title-w': shownWidth(titleProperty) } as CSSProperties : undefined}>
    <table ref={table} className="workspace-db-table" data-handle={rowHandle ? '' : undefined} data-tree={subItemsField(data) ? '' : undefined} aria-label={data.view.name}
      style={preview ? { '--db-table-h': `${preview.height}px` } as CSSProperties : undefined}>
      <colgroup>
        {rowHandle && <col style={{ width: 32 }} />}
        {!hasTitle && <col style={{ width: 48 }} />}
        {columns.map(property => <col key={property.id} data-motion={columnState[property.id]}
          style={{ width: shownWidth(property), '--db-col-w': `${columnWidth(property.id, data.view)}px` } as CSSProperties} />)}
        {!readOnly && <col style={{ width: 'var(--hit)' }} />}
      </colgroup>
      <thead><tr>
        {rowHandle && <th scope="col"><span className="workspace-db-sr">{t('workspacePages.database.rowOrder')}</span></th>}
        {!hasTitle && <th scope="col"><span className="workspace-db-sr">{t('workspacePages.pages.title')}</span></th>}
        {columns.map(property => {
          const width = columnWidth(property.id, data.view);
          // The name inside keeps the heading as wide as its text: it shrinks with the column (--db-col-w is the width it starts from)
          if (columnState[property.id] === 'leaving') return <th key={property.id} scope="col" aria-hidden="true" data-motion="leaving" style={{ '--db-col-w': `${width}px` } as CSSProperties}>
            <span className="workspace-db-column-box"><span className="workspace-db-column"><Icon name={propertyIcon(property)} />{property.name}</span></span>
          </th>;
          // The heading is always the same box as a cell (icon, then the name, from the left edge); only whether it can be pressed differs.
          return <th key={property.id} scope="col" aria-label={property.name} data-column-id={property.id} data-motion={columnState[property.id]} style={{ width: shownWidth(property), ...(columnState[property.id] && { '--db-col-w': `${width}px` }) } as CSSProperties}>
            <span className="workspace-db-column-box">
              {columnsReorderable && <ReorderHandle dimension="column" id={property.id} label={property.name} menuOpen={menu?.dimension === 'column' && menu.id === property.id}
                onMenu={setMenu} onStep={step} onDragStart={reorder.start} />}
              {readOnly || (capabilities.propertyEdit === false && !(changeAllowed(capabilities) && property.id !== 'title'))
                ? <span className="workspace-db-column"><Icon name={propertyIcon(property)} />{property.name}</span>
                : <Action icon={propertyIcon(property)} label={t('workspacePages.properties.editNamed', { property: property.name })} className="workspace-db-column"
                  ref={element => { if (element) headers.current.set(property.id, element); else headers.current.delete(property.id); }}
                  onClick={event => {
                    const box = event.currentTarget.getBoundingClientRect();
                    setColumnMenu({ property, anchor: { x: box.left, y: box.bottom + 4 }, opener: event.currentTarget });
                  }}>{property.name}</Action>}
            </span>
            {!readOnly && capabilities.columnWidths !== false && <WidthHandle property={property} width={width} active={preview?.id === property.id}
              onPreview={value => setPreview(value === undefined ? undefined : { id: property.id, width: value, height: table.current?.offsetHeight ?? 0 })}
              onSave={value => resizeColumn(property.id, value)} />}
          </th>;
        })}
        {!readOnly && <th scope="col" className="workspace-db-add-column"><Action icon="plus" label={t('workspacePages.properties.add')}
          aria-haspopup="menu" aria-expanded={Boolean(addMenu)}
          onClick={event => {
            if (!columnOps) { openProperty(undefined, event.currentTarget); return; }
            const box = event.currentTarget.getBoundingClientRect();
            setAddMenu({ anchor: { x: box.right, y: box.bottom + 4, alignRight: true }, opener: event.currentTarget });
          }} /></th>}
      </tr></thead>
      {sections(data).map(section => {
        const groupKey = JSON.stringify(section.group?.value ?? null);
        const open = !groupsClosed.closed.has(groupKey);
        return <tbody key={groupKey}>
          {section.label && <tr className="workspace-db-group-heading"><th scope="rowgroup" colSpan={count}>
            <GroupHeading label={section.label} count={section.rows.length} open={open} toggle={() => groupsClosed.toggle(groupKey)} />
          </th></tr>}
          {open && (section.label ? treeRows(data, section.rows, closed.closed)
            : withLeaving(treeRows(data, section.rows, closed.closed), node => node.row.id, rowMotion.leaving, row => ({ row, level: 0, children: [] }))
          ).map((node, index) => <TableRow client={client} key={node.row.id} row={node.row} count={count}
            insert={insert && index > 0 && liveRows.has(node.row.id)} stripe={index % 2 === 1} tree={treeInfo(data, node, closed, readOnly, createRow)}
            motion={!liveRows.has(node.row.id) ? 'leaving' : rowMotion.entering.has(node.row.id) ? 'entering' : undefined} columnState={columnState}
            properties={columns} hasTitle={hasTitle} selected={selected} titles={data.relatedTitles} readOnly={readOnly}
            titleEdit={titleEdit} finishTitle={finishTitle} openRow={openRow} openCell={openCell} createRow={createRow} updateRow={updateRow} grid={grid} last={data.rows.at(-1)?.id === node.row.id}
            onRowMenu={readOnly ? undefined : (anchor, opener) => setRowMenuOf(current => opener && current?.opener === opener ? undefined : { row: node.row, anchor, opener })}
            rowMenuOpen={rowMenuOf?.row.id === node.row.id}
            reorderHandle={rowHandle && <ReorderHandle dimension="row" id={node.row.id} label={rowTitle(node.row.title)} menuOpen={rowMenuOf?.row.id === node.row.id}
              onMenu={state => setRowMenuOf(current => current?.opener === state.anchor ? undefined : { row: node.row, anchor: under(state.anchor), opener: state.anchor })}
              onStep={rowsReorderable ? step : () => undefined} onDragStart={rowsReorderable ? reorder.start : () => undefined} />} />)}
        </tbody>;
      })}
      {!readOnly && <tfoot><tr><td colSpan={count} className="workspace-db-footer"><Action icon="plus" label={t('workspacePages.database.appendRow')}
        onClick={() => createRow()}>{t('workspacePages.pages.newPage')}</Action></td></tr></tfoot>}
    </table>
    {!client.pageHost?.offline && !client.pageHost?.blocked && <>
    {columnMenu && columnOps && <Menu label={columnMenu.property.name} anchor={columnMenu.anchor} opener={columnMenu.opener} onClose={() => setColumnMenu(undefined)}
      className="workspace-db-colmenu" title={<Icon name={propertyIcon(columnMenu.property)} />} items={[
      { input: { placeholder: t('workspacePages.properties.name'), value: columnMenu.property.name,
        onCommit: value => { const name = value.trim(); if (name && name !== columnMenu.property.name) columnOps.rename(columnMenu.property, name); } } },
      ...(columnMenu.property.id === 'title' || isComputed(columnMenu.property) || !changeAllowed(capabilities) ? [] : [{ label: t('workspacePages.properties.type'), icon: <Icon name="epic" />, hint: propertyNames[columnMenu.property.kind],
        sub: () => kindsOf([...quickKinds, ...setupKinds]).map(kind => ({ label: propertyNames[kind], disabled: kind === columnMenu.property.kind,
          onClick: () => openProperty(columnMenu.property, columnMenu.opener as HTMLButtonElement, kind) })) }]),
      // Only the kinds with settings the menu cannot hold keep this item (the other kinds have nothing but a name and a kind)
      ...(settingsKinds.includes(columnMenu.property.kind) && changeAllowed(capabilities) ? [{ label: t('workspacePages.properties.settings'), icon: <Icon name="properties" />,
        onClick: () => openProperty(columnMenu.property, columnMenu.opener as HTMLButtonElement) }] : []),
      { sep: true as const },
      { label: t('workspacePages.views.ascending'), icon: <Icon name="asc" />, onClick: () => columnOps.sort(columnMenu.property, 'asc') },
      { label: t('workspacePages.views.descending'), icon: <Icon name="desc" />, onClick: () => columnOps.sort(columnMenu.property, 'desc') },
      { label: t('workspacePages.views.filter'), icon: <Icon name="filter" />, onClick: () => columnOps.filter(columnMenu.opener) },
      { sep: true as const },
      { label: t('workspacePages.properties.insertLeft'), icon: <Icon name="insertLeft" />, onClick: () => void columnOps.insert(columnMenu.property, 'left').then(openNewColumn) },
      { label: t('workspacePages.properties.insertRight'), icon: <Icon name="insertRight" />, onClick: () => void columnOps.insert(columnMenu.property, 'right').then(openNewColumn) },
      { label: t('workspacePages.properties.hideColumn'), icon: <Icon name="hide" />, disabled: columnMenu.property.id === 'title', onClick: () => columnOps.hide(columnMenu.property) },
      // A host that cannot remove columns (Plus) does not offer it: a removal there could not bring the values back
      ...(capabilities.propertyEdit === false ? [] : [{ label: t('workspacePages.actions.delete'), icon: <Icon name="trash" />, danger: true, disabled: columnMenu.property.id === 'title',
        onClick: () => columnOps.remove(columnMenu.property) }]),
    ]} />}
    {addMenu && columnOps && <Menu label={t('workspacePages.properties.add')} anchor={addMenu.anchor} opener={addMenu.opener} onClose={() => setAddMenu(undefined)}
      items={kindsOf([...quickKinds, ...setupKinds]).map(kind => ({ label: propertyNames[kind], icon: <Icon name={propertyIcon({ kind } as Property)} />,
        onClick: () => {
          if (setupKinds.includes(kind)) openProperty(undefined, addMenu.opener as HTMLButtonElement);
          else void columnOps.add(kind).then(openNewColumn);
        } }))} />}
    {rowMenuOf && <Menu label={t('workspacePages.database.rowMore', { row: rowTitle(rowMenuOf.row.title) })} anchor={rowMenuOf.anchor} opener={rowMenuOf.opener}
      onClose={() => setRowMenuOf(undefined)} items={(() => {
        const target = rowMenuOf.row;
        const index = data.rows.findIndex(item => item.id === target.id);
        const moves = (to: number) => () => move('row', target.id, to);
        return [
          // The row's name over the menu (the shared Menu's heading), as in the mock
          { head: rowTitle(target.title) },
          { label: t('workspacePages.database.open'), icon: <Icon name="open" />,
            onClick: () => openRow(target, { currentTarget: rowMenuOf.opener } as MouseEvent<HTMLButtonElement>) },
          ...(rowOps?.copyLink ? [{ label: t('workspacePages.sharing.copyLink'), icon: <Icon name="link" />, confirm: true, onClick: () => rowOps.copyLink?.(target) }] : []),
          ...(rowOps ? [{ label: t('workspacePages.views.duplicate'), icon: <Icon name="copy" />, onClick: () => rowOps.duplicate(target, data.rows[index + 1]) }] : []),
          { sep: true as const },
          { label: t('workspacePages.database.moveUp'), icon: <Icon name="up" />, disabled: !rowsReorderable || index <= 0, onClick: moves(index - 1) },
          { label: t('workspacePages.database.moveDown'), icon: <Icon name="down" />, disabled: !rowsReorderable || index < 0 || index >= data.rows.length - 1, onClick: moves(index + 1) },
          ...(rowOps?.canRemove ? [{ sep: true as const }, { label: t('workspacePages.actions.delete'), icon: <Icon name="trash" />, danger: true, onClick: () => rowOps.remove(target) }] : []),
        ];
      })()} />}
    {menu && <ReorderMenu menu={menu} index={menuIndex} count={menuCount} endAllowed={menu.dimension === 'column' || endAllowed}
      onMove={(dimension, id, to) => move(dimension, id, to)} onClose={() => setMenu(undefined)} />}
    </>}
  </div>;
}

/** Under the element, the menu's left edge on its left edge (`below` of the page menus aligns the right edges) */
function under(element: HTMLElement): PageMenuState['anchor'] {
  const box = element.getBoundingClientRect();
  return { x: box.left, y: box.bottom + 4 };
}

const textCellKinds = new Set(['text', 'number', 'url', 'email', 'phone']);
function textCellValue(value: Value | undefined) {
  return typeof value === 'number' ? String(value) : typeof value === 'string' ? value : '';
}
/** The cells of a table that the arrow keys and Tab move between (they register themselves by row and column) */
type Grid = {
  register: (rowId: string, propertyId: string, element: HTMLElement | null) => void;
  focus: (rowId: string, propertyId: string) => void;
  move: (rowId: string, propertyId: string, rows: number, columns: number) => void;
};
function InlineCellInput({ client, row, property, initial, grid, onSave, onDone }: {
  client: DatabaseClient;
  row: ViewRow; property: Property; initial?: string; grid: Grid; onSave: (value: Value) => Promise<unknown>; onDone: (end: 'enter' | 'escape' | 'blur') => void;
}) {
  const original = textCellValue(row.values[property.id]?.value);
  const [draft, setDraft] = useState(initial ?? original);
  const busy = useRef(false);
  async function commit(end: 'enter' | 'blur') {
    if (busy.current) return;
    const text = draft.trim();
    const value: Value = property.kind === 'number' ? text === '' ? null : Number(text) : text || null;
    if (property.kind === 'number' && text !== '' && !Number.isFinite(value)) { onDone('escape'); return; }
    if (String(original ?? '') === text) { onDone(end); return; }
    busy.current = true;
    try { await onSave(value); onDone(end); } catch { busy.current = false; }
  }
  return <DatabaseInput className="workspace-db-cell-input" ref={element => grid.register(row.id, property.id, element)} autoFocus value={draft}
    type={property.kind === 'number' ? 'number' : 'text'} aria-label={`${rowTitle(row.title)}、${property.name}`}
    onChange={event => {
      const text = event.currentTarget.value.trim();
      setDraft(event.currentTarget.value);
      const value = property.kind === 'number' && text ? Number(text) : text || null;
      draftCell(client, row, text === original ? null : { cells: { [property.id]: value } }, property.id);
    }} onBlur={() => void commit('blur')}
    onKeyDown={event => {
      if (isComposingKey(event.nativeEvent)) return;
      if (event.key === 'Escape') { event.preventDefault(); draftCell(client, row, null, property.id); onDone('escape'); }
      if (event.key === 'Enter') { event.preventDefault(); void commit('enter'); }
      if (event.key === 'Tab') { event.preventDefault(); void commit('blur').then(() => grid.move(row.id, property.id, 0, event.shiftKey ? -1 : 1)); }
    }} />;
}

function TableRow({ client, row, count, insert, stripe, tree, properties, hasTitle, selected, titles, readOnly, onRowMenu, rowMenuOpen, titleEdit, finishTitle, openRow, openCell, createRow, updateRow, reorderHandle, last, grid, motion, columnState }: {
  row: ViewRow; count: number; insert: boolean; stripe: boolean; tree?: TreeInfo; properties: Property[]; hasTitle: boolean;
  /** A deleted row shrinks away ('leaving'); a restored one grows back ('entering') */
  motion?: 'leaving' | 'entering'; columnState: Record<string, 'leaving' | 'entering'>;
  selected?: string; titles: Record<string, string>; reorderHandle?: ReactNode;
  last?: boolean; rowMenuOpen?: boolean; grid: Grid;
  /** Opens the row's menu (the ⠿ handle and right-click) */
  onRowMenu?: (anchor: PageMenuState['anchor'], opener: HTMLElement | null) => void;
} & Pick<LayoutProps, 'client' | 'readOnly' | 'titleEdit' | 'finishTitle' | 'openRow' | 'openCell' | 'createRow' | 'updateRow'>) {
  const [editing, setEditing] = useState<{ property: string; initial?: string }>();
  // Right-click and the touch long press (web/long-press.mjs turns it into a contextmenu) open the same menu as the ⠿ handle
  const menuOf = contextMenuOf(row, onRowMenu && { open: (_row, anchor, opener) => onRowMenu(anchor, opener) });
  function finishEdit(end: 'enter' | 'escape' | 'blur') {
    const current = editing;
    setEditing(undefined);
    if (end === 'enter' && last) createRow();
    else if (end !== 'blur') requestAnimationFrame(() => {
      if (current) grid.focus(row.id, current.property);
    });
  }

  return <>
    {insert && <tr className="workspace-db-insert"><td colSpan={count}>
      <Action icon="plus" label={t('workspacePages.database.insertBefore', { row: rowTitle(row.title) })} onClick={() => createRow(row.id)} />
    </td></tr>}
    <tr className="workspace-db-table-row" data-row-id={row.id} data-level={tree?.level || undefined} data-stripe={stripe || undefined} data-selected={selected === row.id || undefined}
      data-menu={rowMenuOpen || undefined} data-motion={motion} inert={motion === 'leaving' || undefined}
      onContextMenu={menuOf}>
      {reorderHandle && <td className="workspace-db-row-order">{reorderHandle}</td>}
      {!hasTitle && <td><Action icon="open" label={t('workspacePages.actions.openNamed', { name: rowTitle(row.title) })} onClick={event => openRow(row, event)} /></td>}
      {properties.map(property => columnState[property.id] === 'leaving' ? <td key={property.id} aria-hidden="true" data-motion="leaving" /> : <td key={property.id} data-column-id={property.id} data-motion={columnState[property.id]}>
        {property.id === 'title' ? <RowTitle client={client} row={row} open={openRow} selected={selected} edit={titleEdit} finish={finishTitle} inTable readOnly={readOnly} tree={tree} /> :
          editing?.property === property.id && textCellKinds.has(property.kind) ? <InlineCellInput client={client} row={row} property={property} initial={editing.initial} grid={grid}
            onSave={value => updateRow(row, { cells: { [property.id]: value } })} onDone={finishEdit} /> :
          !readOnly && property.kind === 'boolean' ? <Checkbox className="workspace-db-cell-check" ref={element => grid.register(row.id, property.id, element)}
            aria-label={`${rowTitle(row.title)}、${property.name}、${row.values[property.id]?.error
            ? t('workspacePages.actions.error') : displayValue(property, row.values[property.id]?.value ?? null, titles) || t('workspacePages.properties.empty')}`}
            checked={Boolean(row.values[property.id]?.value)}
            onChange={event => void updateRow(row, { cells: { [property.id]: event.currentTarget.checked } })}
            onKeyDown={event => {
              if (isComposingKey(event.nativeEvent)) return;
              const move = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }[event.key];
              if (move) { event.preventDefault(); grid.move(row.id, property.id, move[0], move[1]); return; }
              if (event.key === 'Tab') { event.preventDefault(); grid.move(row.id, property.id, 0, event.shiftKey ? -1 : 1); return; }
              if (event.key === 'Enter') { event.preventDefault(); void updateRow(row, { cells: { [property.id]: !row.values[property.id]?.value } }); }
            }} /> :
          // The text of a related row or a URL opens it; the margin around it edits
          <PropertyCell property={property} cell={row.values[property.id]} titles={titles} compact
            numeric={numeric(property, row.values[property.id]?.value)}
            label={`${rowTitle(row.title)}、${property.name}、${row.values[property.id]?.error
            ? t('workspacePages.actions.error') : displayValue(property, row.values[property.id]?.value ?? null, titles) || t('workspacePages.properties.empty')}`}
            buttonRef={element => grid.register(row.id, property.id, element)}
            onKeyDown={event => {
              if (isComposingKey(event.nativeEvent)) return;
              const move = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }[event.key];
              if (move) { event.preventDefault(); grid.move(row.id, property.id, move[0], move[1]); return; }
              if (event.key === 'Tab') { event.preventDefault(); grid.move(row.id, property.id, 0, event.shiftKey ? -1 : 1); return; }
              if (!textCellKinds.has(property.kind)) return;
              if (event.key === 'Enter') { event.preventDefault(); setEditing({ property: property.id }); }
              else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
                event.preventDefault(); setEditing({ property: property.id, initial: event.key });
              }
            }}
            onEdit={readOnly ? undefined : button => textCellKinds.has(property.kind) ? setEditing({ property: property.id }) : openCell(row, property, button)} />}
      </td>)}
      {!readOnly && <td className="workspace-db-empty-cell" />}
    </tr>
  </>;
}

/** Columns whose values are numbers: their cells line up on the right even while empty */
function numeric(property: Property, value?: Value) {
  return property.kind === 'number' || property.kind === 'formula' && property.resultType === 'number' || typeof value === 'number';
}

function Summary({ row, data, skip = [] }: { row: ViewRow; data: ViewData; skip?: (string | undefined)[] }) {
  const properties = visibleFields(data).filter(property => property.id !== 'title' && !skip.includes(property.id));
  return <span className="workspace-db-summary">{properties.map(property => {
    const cell = row.values[property.id];
    return cell && (cell.value !== null || cell.error) && <span key={property.id} aria-label={property.name}>
      <CellValue property={property} cell={cell} titles={data.relatedTitles} compact link={property.kind === 'relation' || property.kind === 'url'} />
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

/** A horizontal lane of a board grouped by a second column (the view's grouping): a parent row when the grouping is the sub-items column */
type Lane = { key: string; value: Value; label: string; parent?: ViewRow; rows: ViewRow[] };

/** The key one lane is told apart by: a select's option, a relation's first row, else the value itself */
function laneKey(property: Property, value: Value | undefined) {
  if (value === null || value === undefined || Array.isArray(value) && !value.length) return '';
  if (property.kind === 'relation' && Array.isArray(value)) return String(value[0]);
  return typeof value === 'string' ? value : JSON.stringify(value);
}

function boardLanes(data: ViewData, property: Property, cards: ViewRow[], parents: ReadonlySet<string>): Lane[] {
  const sub = subItemsField(data);
  const unset: Lane = { key: '', value: null, rows: [], label: sub?.id === property.id
    ? t('workspacePages.database.noParent') : t('workspacePages.properties.unset') };
  const lanes = new Map<string, Lane>();
  if (sub?.id === property.id) {
    for (const row of data.rows) if (parents.has(row.id)) lanes.set(row.id, { key: row.id, value: [row.id], label: rowTitle(row.title), parent: row, rows: [] });
  } else if (property.kind === 'select') {
    for (const option of property.options) lanes.set(option.id, { key: option.id, value: option.id, label: option.label, rows: [] });
  }
  for (const row of cards) {
    const value = row.values[property.id]?.value ?? null;
    const key = laneKey(property, value);
    if (!key) { unset.rows.push(row); continue; }
    // A parent that is not among the rows (filtered out): the card goes to the lane of the rows without one
    if (sub?.id === property.id && !lanes.has(key)) { unset.rows.push(row); continue; }
    if (!lanes.has(key)) lanes.set(key, { key, value: property.kind === 'relation' ? [key] : value,
      label: displayValue(property, value, data.relatedTitles) || key, rows: [] });
    lanes.get(key)!.rows.push(row);
  }
  // Lanes of a select with no card stay out, as the board's empty groups do; a parent's lane stays to take new sub-items
  return [...lanes.values()].filter(lane => lane.parent || lane.rows.length).concat(unset.rows.length ? [unset] : []);
}

function CardTitle({ row, edit, finish, open }: { row: ViewRow; edit?: string; finish: LayoutProps['finishTitle']; open: RowAction }) {
  if (edit === row.id) return <PageTitleField heading="div" compact value={row.title} label={t('workspacePages.database.rowName')}
    placeholder={t('workspacePages.actions.untitled')} autoFocus onCommit={(title, end) => finish(row, title, end)} onCancel={() => finish(row, null, 'escape')} />;
  // The whole card opens the row on press; this button gives the card a named control for the keyboard and screen readers
  return <div className="workspace-db-card-title"><DatabaseButton className="workspace-db-card-open"
    aria-label={t('workspacePages.actions.openNamed', { name: rowTitle(row.title) })} onClick={event => open(row, event)}>{rowTitle(row.title)}</DatabaseButton></div>;
}

function Board({ onOrder, data, selected, readOnly, rowMenu, titleEdit, finishTitle, openRow, createRow, updateRow, client, saveOptions, reportError }: LayoutProps) {
  const property = groupingField(data);
  const canMove = !readOnly && property?.kind === 'select';
  const [dragging, setDragging] = useState<ViewRow>();
  const [over, setOver] = useState<string>();
  const [moving, setMoving] = useState<string>();
  const sub = subItemsField(data);
  // With sub-items, a row that has some is the parent of the cards (a lane, or the name under each card), not a card itself
  const parents = new Set(sub ? data.rows.flatMap(row => parentOf(row, sub.id) ?? []).filter(id => data.rows.some(row => row.id === id)) : []);
  const groups = sections(data).map(section => ({ ...section, rows: section.rows.filter(row => !parents.has(row.id)) }));
  const hasUnassignedGroup = groups.some(section => section.group?.value === null);
  const capabilities = useCapabilities();
  const editableOptions = !readOnly && property?.kind === 'select' && changeAllowed(capabilities);
  const [renaming, setRenaming] = useState<string>();
  const [adding, setAdding] = useState<HTMLElement>();
  const [removing, setRemoving] = useState<{ option: Option; anchor: HTMLElement }>();
  const headers = useRef(new Map<string, HTMLElement>());
  const closed = useClosed();
  const laneField = fields(data.database, data.view).find(item => item.id === data.view.settings.groupBy && item.id !== property?.id);
  const lanes = laneField && boardLanes(data, laneField, groups.flatMap(section => section.rows), parents);
  useReportOrder(onOrder, lanes
    ? lanes.flatMap(lane => [...(lane.parent ? [lane.parent.id] : []),
      ...(closed.closed.has(lane.key) ? [] : groups.flatMap(section => section.rows.filter(row => lane.rows.includes(row)).map(row => row.id)))])
    : groups.flatMap(section => section.rows.map(row => row.id)));
  const laneMovable = laneField && !readOnly && (laneField.kind === 'select' || laneField.id === sub?.id);
  const status = statusField(data.database, data.view);
  const rowsById = new Map(data.rows.map(row => [row.id, row]));
  const currentOptions = property?.kind === 'select' ? property.options : [];
  async function writeOptions(next: Option[]) {
    if (property?.kind !== 'select') return;
    try { await saveOptions(property, next); }
    catch (error) { reportError(errorMessage(error)); throw error; }
  }
  const fireOptions = (next: Option[]) => void writeOptions(next).catch(() => {});
  function drop(row: ViewRow, value: Value, before?: ViewRow, lane?: Lane) {
    setDragging(undefined);
    setOver(undefined);
    setMoving(undefined);
    if (!property || before?.id === row.id) return;
    const laneChange = lane && laneField && laneMovable && laneKey(laneField, row.values[laneField.id]?.value ?? null) !== lane.key;
    void updateRow(row, { cells: { [property.id]: value, ...(laneChange ? { [laneField.id]: lane.value } : {}) },
      ...(before && !data.view.settings.sorts.length ? { beforeRowId: before.id } : {}) }).catch(() => {});
  }
  function columnHeader(section: typeof groups[number]) {
    const value = section.group?.value ?? null;
    const option = property?.kind === 'select' ? property.options.find(item => item.id === value) : undefined;
    return <header className="workspace-db-board-header" ref={node => {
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
    </header>;
  }
  function card(row: ViewRow, value: Value, lane?: Lane) {
    const parent = sub && !lane?.parent ? parentOf(row, sub.id) : undefined;
    const parentTitle = parent && (rowsById.has(parent) ? rowTitle(rowsById.get(parent)!.title) : data.relatedTitles[parent]);
    return <div key={row.id} className="workspace-db-card" data-row-id={row.id} data-menu={rowMenu?.current === row.id || undefined}
      data-selected={selected === row.id || undefined} data-dragging={dragging?.id === row.id || undefined} tabIndex={0} role="group" aria-label={rowTitle(row.title)}
      draggable={canMove && titleEdit !== row.id}
      onDragStart={event => { event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', row.id); setDragging(row); }}
      onDragEnd={() => { setDragging(undefined); setOver(undefined); }}
      onDragOver={event => {
        if (!dragging || !canMove || dragging.id === row.id) return;
        event.preventDefault();
        event.stopPropagation();
        const box = event.currentTarget.getBoundingClientRect();
        const after = event.clientY >= box.top + box.height / 2;
        const next = after ? event.currentTarget.nextElementSibling?.getAttribute('data-row-id') : row.id;
        setOver(`${lane?.key ?? ''}\u0000${JSON.stringify(value)}\u0000${next ?? `end:${row.id}`}`);
      }}
      onContextMenu={contextMenuOf(row, rowMenu)}
      data-drop-before={dragging && over === `${lane?.key ?? ''}\u0000${JSON.stringify(value)}\u0000${row.id}` || undefined}
      data-drop-after={dragging && over === `${lane?.key ?? ''}\u0000${JSON.stringify(value)}\u0000end:${row.id}` || undefined}
      onClick={event => {
        if ((event.target as Element).closest('button, input, textarea, select, a, .workspace-db-board-destinations')) return;
        openRow(row, event);
      }}
      onKeyDown={event => {
        if (event.target !== event.currentTarget || (event.key !== 'Enter' && event.key !== ' ') || event.altKey) return;
        event.preventDefault();
        openRow(row, event as unknown as MouseEvent<HTMLElement>);
      }}
      onDrop={event => {
        if (!dragging || !canMove) return;
        event.preventDefault();
        event.stopPropagation();
        const box = event.currentTarget.getBoundingClientRect();
        const after = event.clientY >= box.top + box.height / 2;
        const next = after ? event.currentTarget.nextElementSibling?.getAttribute('data-row-id') : row.id;
        drop(dragging, value, next ? rowsById.get(next) : undefined, lane);
      }}>
      <CardTitle row={row} edit={titleEdit} finish={finishTitle} open={openRow} />
      <Summary row={row} data={data} skip={[property?.id, laneField?.id, sub?.id]} />
      {parentTitle && parent && <DatabaseButton className="workspace-db-card-parent"
        aria-label={t('workspacePages.actions.openNamed', { row: parentTitle })}
        onClick={event => openRow(rowsById.get(parent) ?? { id: parent, title: parentTitle, position: 0, version: 0, values: {} }, event)}>
        <Icon name="epic" /><span>{parentTitle}</span>
      </DatabaseButton>}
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
    </div>;
  }
  function dropTarget(key: string, value: Value, lane?: Lane) {
    return {
      'data-drop': over === key || undefined,
      onDragOver: (event: React.DragEvent) => { if (dragging && canMove) { event.preventDefault(); setOver(key); } },
      onDrop: (event: React.DragEvent) => { if (dragging && canMove) { event.preventDefault(); drop(dragging, value, undefined, lane); } },
    };
  }
  const addStatus = editableOptions && property?.kind === 'select' && <div className="workspace-db-board-add">
    <DatabaseButton title={t('workspacePages.database.addStatus')} aria-label={t('workspacePages.database.addStatus')} onClick={event => setAdding(event.currentTarget)}>
      {t('workspacePages.database.addStatus')}
    </DatabaseButton>
  </div>;
  const columns = { '--columns': groups.length } as CSSProperties;
  return <div className="workspace-db-scroll workspace-db-board" data-lanes={lanes ? true : undefined} role="region" aria-label={t('workspacePages.database.scrollBoard')} tabIndex={0}>
    {lanes ? <div className="workspace-db-board-lanes" style={columns}>
      <div className="workspace-db-board-columns">{groups.map(section => <div key={JSON.stringify(section.group?.value ?? null)}>{columnHeader(section)}</div>)}</div>
      {lanes.map(lane => {
        const open = !closed.closed.has(lane.key);
        const parent = lane.parent;
        const children = parent && sub ? data.rows.filter(row => parentOf(row, sub.id) === parent.id) : [];
        const progress = parent ? progressOf(children, status) : undefined;
        const tree: TreeInfo | undefined = parent && {
          level: 0, children: children.length, open, toggle: () => closed.toggle(lane.key), progress,
          addChild: readOnly || !sub ? undefined : () => { closed.toggle(lane.key, true); createRow(undefined, { [sub.id]: [parent.id] }); },
        };
        return <section key={lane.key || 'unset'} className="workspace-db-board-lane" aria-label={lane.label}>
          <div className="workspace-db-board-lane-header" data-selected={parent && selected === parent.id || undefined}
            onContextMenu={parent ? contextMenuOf(parent, rowMenu) : undefined}>
            {lane.key ? <DatabaseButton className="workspace-db-chevron" aria-expanded={open}
              aria-label={toggleLabel(open, lane.label)}
              title={toggleLabel(open, lane.label)}
              onClick={() => closed.toggle(lane.key)}><Icon name="chevron" /></DatabaseButton> : <span className="workspace-db-chevron-space" />}
            <h3 data-unset={!lane.key || undefined}>{lane.label}</h3>
            {progress ? <ProgressCount progress={progress} /> : <span className="workspace-db-progress">{lane.rows.length}</span>}
            {parent && <RowActions row={parent} tree={tree} open={openRow} selected={selected} />}
          </div>
          {open && <div className="workspace-db-board-lane-grid">{groups.map(section => {
            const value = section.group?.value ?? null;
            const key = `${lane.key}\u0000${JSON.stringify(value)}`;
            const rows = section.rows.filter(row => lane.rows.includes(row));
            return <div key={key} className="workspace-db-board-cell" aria-label={section.label} role="group" {...dropTarget(key, value, lane)}>
              {rows.map(row => card(row, value, lane))}
            </div>;
          })}</div>}
        </section>;
      })}
      {addStatus}
    </div> : <>
      {groups.map(section => {
        const value = section.group?.value ?? null;
        const key = JSON.stringify(value);
        return <section key={key} aria-label={section.label ?? t('workspacePages.database.row')} className="workspace-db-board-group"
          {...dropTarget(key, value)}>
          {columnHeader(section)}
          {section.rows.map(row => card(row, value))}
          {!readOnly && <Action className="workspace-db-board-new-row" icon="plus"
            label={t('workspacePages.database.addRowTo', { group: section.label ?? t('workspacePages.views.board') })}
            onClick={() => createRow(undefined, canMove ? { [property.id]: value } : undefined)}>
            {t('workspacePages.actions.new')}
          </Action>}
        </section>;
      })}
      {addStatus}
    </>}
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

function List({ onOrder, data, selected, readOnly, rowMenu, titleEdit, finishTitle, openRow, createRow }: LayoutProps) {
  const closed = useClosed();
  const groupsClosed = useClosedGroups(data);
  const sub = subItemsField(data);
  useReportOrder(onOrder, sections(data).flatMap(section => treeRows(data, section.rows, closed.closed).map(node => node.row.id)));
  return <div className="workspace-db-list">
    {sections(data).map(section => {
      const groupKey = JSON.stringify(section.group?.value ?? null);
      const open = !groupsClosed.closed.has(groupKey);
      return <section key={groupKey}>
        {section.label && <h3><GroupHeading label={section.label} count={section.rows.length} open={open} toggle={() => groupsClosed.toggle(groupKey)} /></h3>}
        {open && <ul>{treeRows(data, section.rows, closed.closed).map(node => {
          const { row } = node;
          const tree = treeInfo(data, node, closed, readOnly, createRow);
          return <li key={row.id} data-level={tree?.level || undefined} data-menu={rowMenu?.current === row.id || undefined} onContextMenu={contextMenuOf(row, rowMenu)}>
            {tree && <TreeLead tree={tree} title={row.title} />}
            <RowTitle row={row} open={openRow} selected={selected} edit={titleEdit} finish={finishTitle} />
            {tree?.progress && <ProgressCount progress={tree.progress} />}
            <Summary row={row} data={data} skip={[sub?.id]} />
            {titleEdit !== row.id && <RowActions row={row} tree={tree} />}
            <RowMore row={row} menu={rowMenu} />
          </li>;
        })}</ul>}
      </section>;
    })}
    {!readOnly && <Action icon="plus" label={t('workspacePages.database.appendRow')} onClick={() => createRow()}>{t('workspacePages.pages.newPage')}</Action>}
  </div>;
}

export function ViewLayout(props: LayoutProps) {
  const Layout = { table: Table, board: Board, list: List, calendar: Calendar }[props.data.view.kind];
  return <div className="workspace-db-view-layout">
    <Layout {...props} />
  </div>;
}
