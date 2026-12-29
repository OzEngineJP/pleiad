import { restoreColumnSettings } from '../../../../core/workspace-data/column-settings.mjs';
import { t } from '../../../i18n.mjs';
import {
  useCallback, useContext, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type MouseEvent, type ReactNode,
} from 'react';
import { DelayedWait } from '../../components/DelayedWait';
import { TabList, TabPanel } from '../../components/Tabs';
import { DatabaseButton, DatabaseInput, DatabasePopover } from '../../components/WorkspaceDatabaseControls';
import { Button } from '../../components/Controls';
import { Menu } from '../../components/Menu';
import { isComposingKey } from '../../../keyboard.mjs';
import { PageMenu, below, type PageMenuState } from '../tree/PageMenu';
import type { Notice } from '../delete-page';
import { RowRoute, type DatabasePageOptions } from './row-route';
import { PageTitleField } from '../PageTitleField';
import { RightPanePortal, RightPaneProvider, useRightPane, type RightPaneSpec } from '../right-pane';
import { RowShareRegisterContext } from '../row-share';
import { BackToChat } from '../BackToChat';
import { Icon as PageIcon } from '../Icon';
import { CapabilitiesContext, changeAllowed, usePagesCapabilities } from './capabilities';
import { Action, EditorForm, Icon } from './controls';
import { ProgressCount, ViewLayout, type RowMenu, type TitleEnd } from './Layouts';
import { parentOf, progressOf, statusField, subItemsField } from './hierarchy';
import { CellEditor, CellValue, PropertyCell, PropertyEditor, propertyIcon } from './Properties';
import { readPeople, rememberPerson } from './people';
import { reorderItems } from './Reorder';
import { ExportData, ImportData } from './Transfer';
import { Filters, NewView, Sorts, ViewOptions } from './ViewSettings';
import { filterChipText } from './conditions';
import {
  columnWidth, databaseTitle, displayValue, errorMessage, fields, isComputed, rowTitle, settingsForSave, titleProperty, withoutColumn,
  type BlockLocation, type Database, type Location,
  type Option, type Page, type Property, type RowData, type RowPatch, type Value, type View, type ViewData, type ViewRow, withFileNames,
} from './model';
import { useDatabaseQuery, useLiveDatabase, withRowDrafts, writeDatabase, type DatabaseClient } from './queries';
import './database.css';

type RenderRowPage = (input: { pageId: string }) => ReactNode;

/** Names offered by a user cell: the saved local history first, then names already visible in this database. */
function peopleSuggestions(database: Database, historyKey: string, data?: ViewData) {
  const people = database.properties.filter(property => property.kind === 'person').map(property => property.id);
  const visible = data?.rows.flatMap(row => people.map(id => row.values[id]?.value)) ?? [];
  return [...readPeople(historyKey), ...visible].filter((name, index, all): name is string =>
    typeof name === 'string' && !!name.trim() && all.indexOf(name) === index);
}

// Deleting a row is the page list's delete (with its "元に戻す" notice). The host passes it only where the person may delete.
type SharedProps = { client: DatabaseClient; renderRowPage?: RenderRowPage; onDeleteRow?: (rowId: string) => void; onCopyRowLink?: (rowId: string) => void; notify?: Notice };
export type DatabaseBlockProps = SharedProps & BlockLocation & {
  display?: 'inline' | 'linked' | 'full';
  focusTitle?: boolean;
  onTitleFocused?: () => void;
  onOpenDatabase?: (location: Location) => void;
};
/** banner: ヘッダーの下に出す帯（保存容量の知らせ）。データベースの画面は、ページの画面と同じ位置に出す */
export type DatabasePageProps = SharedProps & Location & DatabasePageOptions & {
  onBack?: () => void; listOpener?: ReactNode; onShare?: () => void; onCopyLink?: () => void; onDelete?: () => void; banner?: ReactNode;
};
type Editor = { anchor: HTMLButtonElement } & (
  | { kind: 'newView' | 'filters' | 'sorts' | 'options' | 'menu' | 'import' | 'export' }
  | { kind: 'property'; property?: Property; initialKind?: Property['kind'] }
  | { kind: 'cell'; row: ViewRow; property: Property }
  | { kind: 'deleteView'; view: View }
);
const editorNames = {
  newView: t('workspacePages.views.add'), filters: t('workspacePages.views.filter'), sorts: t('workspacePages.views.sort'), options: t('workspacePages.views.visibility'),
  menu: t('workspacePages.database.actions'), import: t('workspacePages.transfer.importTitle'), export: t('workspacePages.transfer.exportTitle'),
  property: t('workspacePages.properties.settings'), cell: t('workspacePages.properties.cellValue'), deleteView: t('workspacePages.views.delete'),
};
const mobileQuery = '(max-width: 700px)';
const noSubscription = () => () => {};

function subscribeMobile(listener: () => void) {
  const media = matchMedia(mobileQuery);
  media.addEventListener('change', listener);
  return () => media.removeEventListener('change', listener);
}
const mobileSnapshot = () => matchMedia(mobileQuery).matches;

function LoadState({ error, retry }: { error: unknown; retry: () => void }) {
  return error == null ? <DelayedWait label={t('workspacePages.database.loading')}>{t('workspacePages.actions.loading')}</DelayedWait> :
    <div className="workspace-db-state"><p role="alert">{errorMessage(error)}</p>
      <DatabaseButton onClick={retry}>{t('workspacePages.actions.reload')}</DatabaseButton></div>;
}

export function DatabaseBlock({ client, pageId, blockId, display = 'inline', focusTitle, onTitleFocused, onOpenDatabase, renderRowPage, onDeleteRow, onCopyRowLink, notify }: DatabaseBlockProps) {
  const pane = useRightPane();
  const resolved = useDatabaseQuery<ViewData | null>(client, 'resolveView', { pageId, blockId });
  if (resolved.data === null) return <p className="workspace-db-muted" role="status">{t('workspacePages.views.linkUnavailable')}</p>;
  if (!resolved.data) return <LoadState error={resolved.error} retry={resolved.retry} />;
  const data = resolved.data;
  const surface = <DatabaseSurface key={JSON.stringify([pageId, blockId, data.database.id, data.view.id])}
    client={client} definition={data.database} preferred={data.view.id}
    block={{ pageId, blockId }} resolved={data} display={display} focusTitle={focusTitle} onTitleFocused={onTitleFocused}
    onOpenDatabase={onOpenDatabase} renderRowPage={renderRowPage}
    onDeleteRow={onDeleteRow} onCopyRowLink={onCopyRowLink} notify={notify} />;
  return pane ? surface : <RightPaneProvider>{surface}</RightPaneProvider>;
}

export function DatabasePage({ client, databaseId, viewId, initialRowId, heading, onBack, renderRowPage, listOpener, onShare, onCopyLink, onDelete, onDeleteRow, onCopyRowLink, notify, banner }: DatabasePageProps) {
  const definition = useDatabaseQuery<Database>(client, 'getDatabase', { id: databaseId });
  if (!definition.data) return <>{listOpener && <header className="wp-top">{listOpener}<BackToChat /></header>}
    <LoadState error={definition.error} retry={definition.retry} /></>;
  const surface = <DatabaseSurface key={JSON.stringify([databaseId, viewId])} client={client}
    definition={definition.data} preferred={viewId} heading={heading} initialRowId={initialRowId} display="full" onBack={onBack}
    renderRowPage={renderRowPage} listOpener={listOpener} onShare={onShare} onCopyLink={onCopyLink} onDelete={onDelete} onDeleteRow={onDeleteRow} onCopyRowLink={onCopyRowLink} notify={notify} banner={banner} />;
  return <RightPaneProvider>{surface}</RightPaneProvider>;
}

function DatabaseSurface({ client, definition, heading, initialRowId, preferred, block, resolved, display, focusTitle, onTitleFocused, onOpenDatabase, onBack, renderRowPage, listOpener, onShare, onCopyLink, onDelete, onDeleteRow, onCopyRowLink, notify, banner }: SharedProps & DatabasePageOptions & {
  definition: Database; preferred?: string; display: 'inline' | 'full' | 'linked';
  block?: BlockLocation; resolved?: ViewData; focusTitle?: boolean; onTitleFocused?: () => void; onOpenDatabase?: DatabaseBlockProps['onOpenDatabase']; onBack?: () => void;
  listOpener?: ReactNode; onShare?: () => void; onCopyLink?: () => void; onDelete?: () => void; banner?: ReactNode;
}) {
  const [pageMenu, setPageMenu] = useState<PageMenuState | null>(null);
  // The menu of one row: opened from a row ("…" or right-click) or from the heading of the opened row
  const [rowMenu, setRowMenu] = useState<(PageMenuState & { id: string }) | null>(null);
  const frozen = client.pageHost?.offline || client.pageHost?.blocked;
  const removeRow = client.readOnly ? undefined : onDeleteRow;
  const [selection, setActive] = useState(preferred);
  const active = selection ?? definition.views[0]?.id;
  // A view this screen has just added is missing from the definition until the refresh answers; that is not a deletion.
  const pendingViews = useRef(new Set<string>());
  const [editor, setEditor] = useState<Editor>();
  const route = useContext(RowRoute);
  const [rowId, setRowId] = useState(initialRowId ?? (!block ? route?.side : undefined));
  const [shownOrder, setShownOrder] = useState<string[]>();
  const reportOrder = useCallback((ids?: string[]) => {
    setShownOrder(current => current === ids || (current && ids && current.length === ids.length && current.every((id, index) => id === ids[index])) ? current : ids);
  }, []);
  const [shareRow, setShareRow] = useState<(() => void) | undefined>();
  const registerRowShare = useCallback((share?: () => void) => {
    setShareRow(current => current === share ? current : share);
  }, []);
  const [titleEdit, setTitleEdit] = useState<string>();
  const [full, setExpanded] = useState(Boolean(initialRowId));
  const expanded = full || Boolean(rowId && route?.expanded === rowId);
  const [notice, setNotice] = useState('');
  const [failure, setFailure] = useState('');
  const deletedColumn = useRef<{ property: Property; propertyIndex: number; views: View[] } | null>(null);
  // The menu of a view tab (rename, duplicate, delete) and the tab whose name is being typed in place
  const [tabMenu, setTabMenu] = useState<PageMenuState & { id: string }>();
  const [viewPicker, setViewPicker] = useState<PageMenuState>();
  const [renamingView, setRenamingView] = useState<string>();
  const tabStrip = useRef<HTMLDivElement>(null);
  const [tabEdges, setTabEdges] = useState({ start: false, end: false });
  const mobile = useSyncExternalStore(subscribeMobile, mobileSnapshot);
  const focusReturn = useRef<HTMLElement | null>(null);
  const paneOwner = useRef<object>({}).current;
  const tabRefs = useRef(new Map<string, HTMLButtonElement>());
  const toolbarAdd = useRef<HTMLButtonElement>(null);
  const id = useId();
  const canReuse = resolved?.view.id === active;
  const linked = client.readOnly && !frozen ? undefined : block;
  const query = useDatabaseQuery<ViewData | null>(client, linked ? 'resolveView' : 'getView', !active || canReuse ? null :
    { ...(linked ?? { databaseId: definition.id }), viewId: active });
  const page = useDatabaseQuery<Page>(client, 'getPage', heading ? null : { id: definition.id });
  const row = useDatabaseQuery<RowData>(client, 'getRow', rowId ? { id: rowId, includeValues: true } : null);
  // Changes saved by other screens (Plus) show while the database is open
  useLiveDatabase(client, definition.id);
  // The entries the host cannot save are not shown
  const capabilities = usePagesCapabilities(client);
  // File cells show their attachments by name through the same map as related rows
  const loaded = canReuse ? resolved : query.data;
  const data = useMemo(() => {
    if (!loaded) return loaded;
    return withFileNames(client.pageHost ? { ...loaded, rows: withRowDrafts(client, loaded.rows) } : loaded);
  }, [client, loaded, frozen]);
  const recovery = client.pageHost?.recovery;
  const rowError = useSyncExternalStore(recovery?.subscribe ?? noSubscription,
    () => recovery && data?.rows.find(row => recovery.error(row.id)));
  // A view has the title and cells already. Start opening the body while refreshing the row.
  const rowData = useMemo(() => {
    if (row.data) return withFileNames(row.data);
    if (!rowId || !data || row.error) return;
    const listed = data.rows.find(item => item.id === rowId);
    return listed && { ...listed, relatedTitles: data.relatedTitles };
  }, [rowId, row.data, row.error, data]);
  const database = data?.database ?? definition;
  const view = data?.view ?? database.views.find(item => item.id === active);
  const title = heading?.title ?? page.data?.title;
  const name = title !== undefined ? databaseTitle(title) : t('workspacePages.database.title');
  const overlay = rowId && (mobile || expanded);
  useEffect(() => { if (focusTitle && title !== undefined) onTitleFocused?.(); }, [focusTitle, onTitleFocused, title]);

  useEffect(() => {
    function undoKey(event: globalThis.KeyboardEvent) {
      if (!frozen && (event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === 'z' && deletedColumn.current
        && !(event.target instanceof HTMLElement && event.target.closest('input, textarea, select, [contenteditable]'))) {
        event.preventDefault();
        void restoreColumn();
      }
    }
    document.addEventListener('keydown', undoKey);
    return () => document.removeEventListener('keydown', undoKey);
  });
  function closeEditor(restoreFocus = true) {
    setEditor(undefined);
    if (!restoreFocus || !editor) return;
    const focusAnchor = () => editor.anchor.focus({ preventScroll: true });
    if (editor.kind === 'import') requestAnimationFrame(focusAnchor);
    else focusAnchor();
  }
  function selectView(viewId: string | undefined, pending = false) {
    if (viewId && pending) pendingViews.current.add(viewId);
    setActive(viewId);
    setEditor(undefined);
    setTitleEdit(undefined);
    setFailure('');
  }
  function keyOnTab(event: KeyboardEvent, index: number) {
    const ids = database.views.map(item => item.id);
    const next = ({ ArrowLeft: (index + ids.length - 1) % ids.length,
      ArrowRight: (index + 1) % ids.length, Home: 0, End: ids.length - 1 } as Record<string, number>)[event.key];
    if (next === undefined) return;
    event.preventDefault();
    selectView(ids[next]);
    tabRefs.current.get(ids[next])?.focus();
  }
  // The ends of the tab strip fade while more tabs are scrolled out on that side
  function measureTabs() {
    const strip = tabStrip.current;
    if (!strip) return;
    const start = strip.scrollLeft > 1;
    const end = strip.scrollLeft + strip.clientWidth < strip.scrollWidth - 1;
    setTabEdges(current => current.start === start && current.end === end ? current : { start, end });
  }
  useEffect(() => {
    if (!selection) return;
    if (definition.views.some(item => item.id === selection)) {
      pendingViews.current.delete(selection);
      return;
    }
    if (!pendingViews.current.has(selection)) setActive(definition.views[0]?.id);
  }, [definition.views, selection]);
  useEffect(() => {
    tabRefs.current.get(active ?? '')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    measureTabs();
    const strip = tabStrip.current;
    if (!strip || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measureTabs);
    observer.observe(strip);
    return () => observer.disconnect();
  }, [active, database.views.length]);
  function focusTab(viewId?: string) {
    requestAnimationFrame(() => tabRefs.current.get(viewId ?? active ?? '')?.focus({ preventScroll: true }));
  }
  async function renameView(target: View, value: string | null) {
    setRenamingView(undefined);
    focusTab(target.id);
    const name = value?.trim();
    if (!name || name === target.name) return;
    setFailure('');
    try { await saveDefinition(database.properties, database.views.map(item => item.id === target.id ? { ...item, name } : item)); }
    catch (error) { setFailure(errorMessage(error)); }
  }
  async function duplicateView(target: View) {
    setFailure('');
    const copy: View = { ...target, id: crypto.randomUUID(), name: t('workspacePages.views.copyName', { name: target.name }) };
    try {
      await saveDefinition(database.properties, [...database.views, copy]);
      selectView(copy.id, true);
      focusTab(copy.id);
    } catch (error) { setFailure(errorMessage(error)); }
  }
  async function deleteView(target: View) {
    setFailure('');
    const index = database.views.findIndex(item => item.id === target.id);
    const rest = database.views.filter(item => item.id !== target.id);
    try {
      await saveDefinition(database.properties, rest);
      // The tab before the deleted one takes the selection (the first, when the first was deleted)
      if (target.id === active) {
        const next = rest[Math.max(0, index - 1)]?.id;
        selectView(next);
        focusTab(next);
      } else focusTab();
      setNotice(t('workspacePages.views.deleted', { name: target.name }));
    } catch (error) { setFailure(errorMessage(error)); throw error; }
  }
  const tabMenuView = tabMenu && database.views.find(item => item.id === tabMenu.id);
  function openRow(pageId: string, trigger: HTMLElement) {
    focusReturn.current = trigger;
    setRowMenu(null);
    setExpanded(false);
    setRowId(pageId);
  }
  // Pressing the "…" that opened the menu closes it again
  function openRowMenu(id: string, anchor: PageMenuState['anchor'], opener: HTMLElement | null) {
    setRowMenu(current => opener && current?.opener === opener ? null : { id, anchor, opener });
  }
  function deleteRow(target: string) {
    setRowMenu(null);
    if (target === rowId) { setRowId(undefined); setExpanded(false); }
    // The row leaves the list a moment later: the focus waits on the toolbar, not on a button about to go
    requestAnimationFrame(() => toolbarAdd.current?.focus({ preventScroll: true }));
    removeRow?.(target);
  }
  const rowMenuOf: RowMenu | undefined = removeRow ? { open: (row, anchor, opener) => openRowMenu(row.id, anchor, opener), current: rowMenu?.id } : undefined;
  function closeRow() {
    if (initialRowId) return onBack?.();
    if (expanded) route?.back();
    setRowId(undefined);
    setExpanded(false);
    requestAnimationFrame(() => {
      const target = focusReturn.current?.isConnected ? focusReturn.current : toolbarAdd.current;
      target?.focus({ preventScroll: true });
    });
  }
  function saveDefinition(properties: Property[], views: View[]) {
    const sending = views.map(item => ({ ...item, settings: settingsForSave(item.settings) }));
    return writeDatabase(client, 'saveDatabase',
      { id: database.id, properties, views: sending, ifRevision: database.revision }, { idempotent: true });
  }
  async function saveView(next: View) {
    await saveDefinition(database.properties, database.views.map(item => item.id === next.id ? next : item));
    closeEditor();
  }
  function visibleColumns(target: View) {
    return target.settings.columns ?? ['title', ...database.properties.map(property => property.id)];
  }
  // A new column of a kind that needs no setting: named after its kind (names are unique in a database)
  function newColumn(kind: Property['kind']): Property {
    const base = t(`workspacePages.properties.${kind}`);
    const taken = new Set(database.properties.map(item => item.name));
    let name = base;
    for (let number = 2; taken.has(name); number++) name = `${base} ${number}`;
    const id = crypto.randomUUID();
    return (kind === 'select' || kind === 'multi_select' ? { id, name, kind, options: [] } : { id, name, kind }) as Property;
  }
  async function insertColumn(anchorProperty: Property, direction: 'left' | 'right') {
    const property = newColumn('text');
    const views = database.views.map(item => {
      if (item.id !== view?.id) return item;
      const columns = [...visibleColumns(item)];
      columns.splice(Math.max(0, columns.indexOf(anchorProperty.id) + (direction === 'right' ? 1 : 0)), 0, property.id);
      return { ...item, settings: { ...item.settings, columns } };
    });
    await saveDefinition([...database.properties, property], views);
    return property.id;
  }
  async function addColumn(kind: Property['kind']) {
    const property = newColumn(kind);
    const columns = view ? [...visibleColumns(view), property.id] : undefined;
    const views = database.views.map(item => item.id === view?.id && columns
      ? { ...item, settings: { ...item.settings, columns } } : item);
    await saveDefinition([...database.properties, property], views);
    return property.id;
  }
  async function hideColumn(property: Property) {
    if (!view) return;
    await saveView({ ...view, settings: { ...view.settings, columns: visibleColumns(view).filter(id => id !== property.id) } });
  }
  async function sortColumn(property: Property, direction: 'asc' | 'desc') {
    if (!view) return;
    await saveView({ ...view, settings: { ...view.settings, sorts: [{ propertyId: property.id, direction }] } });
  }
  const latestRestore = useRef(restoreColumn);
  const restoringColumn = useRef(false);
  useEffect(() => { latestRestore.current = restoreColumn; });
  async function restoreColumn() {
    const deleted = deletedColumn.current;
    if (!deleted || restoringColumn.current) return;
    if (database.properties.some(item => item.id === deleted.property.id)) {
      deletedColumn.current = null;
      return;
    }
    const properties = [...database.properties];
    properties.splice(Math.min(deleted.propertyIndex, properties.length), 0, deleted.property);
    const byId = new Map(deleted.views.map(item => [item.id, item]));
    const views = database.views.map(item => {
      const before = byId.get(item.id);
      return before ? { ...item, settings: restoreColumnSettings(item.settings, before.settings, deleted.property.id) } : item;
    });
    restoringColumn.current = true;
    setFailure('');
    try {
      await saveDefinition(properties, views);
      if (deletedColumn.current === deleted) deletedColumn.current = null;
    } catch (error) { setFailure(errorMessage(error)); }
    finally { restoringColumn.current = false; }
  }
  async function removeColumn(property: Property) {
    const snapshot = { property, propertyIndex: database.properties.findIndex(item => item.id === property.id), views: database.views };
    try {
      await saveDefinition(database.properties.filter(item => item.id !== property.id), database.views.map(item => withoutColumn(item, property.id)));
      deletedColumn.current = snapshot;
      notify?.(t('workspacePages.properties.columnDeleted', { property: property.name }), {
        label: t('workspacePages.pages.restore'), onClick: () => void latestRestore.current(),
      });
      if (!notify) setNotice(t('workspacePages.properties.columnDeleted', { property: property.name }));
    } catch (error) { setFailure(errorMessage(error)); }
  }
  function saveOptions(property: Property & { options: Option[] }, options: Option[]) {
    const properties = database.properties.map(item => item.id === property.id ? { ...property, options } : item);
    return saveDefinition(properties, database.views);
  }
  async function saveProperty(next: Property, width?: number) {
    const widths = view && width !== undefined && width !== columnWidth(next.id, view)
      ? { ...view.settings.columnWidths, [next.id]: width } : view?.settings.columnWidths;
    if (next.id === 'title' && view) {
      return saveView({ ...view, settings: { ...view.settings,
        titleName: next.name || (view.settings.titleName !== undefined ? null : undefined), columnWidths: widths } });
    }
    const exists = database.properties.some(item => item.id === next.id);
    const properties = exists ? database.properties.map(item => item.id === next.id ? next : item) : [...database.properties, next];
    const columns = !exists && view?.settings.columns ? [...view.settings.columns, next.id] : view?.settings.columns;
    const views = database.views.map(item => item.id === view?.id ?
      { ...item, settings: { ...item.settings, columns, columnWidths: widths } } : item);
    await saveDefinition(properties, views);
    closeEditor();
  }
  async function reorderColumn(data: ViewData, propertyId: string, to: number) {
    const columns = reorderItems(data.columns, propertyId, to);
    if (!columns) return;
    await saveView({ ...data.view, settings: { ...data.view.settings, columns } });
  }
  async function updateRow(target: ViewRow, patch: RowPatch) {
    return writeDatabase<RowData>(client, 'updateRow', { id: target.id, ifVersion: target.version, ...patch }, { idempotent: true, original: target });
  }
  function saveDatabaseTitle(title: string) {
    if (heading) return heading.rename(title);
    if (!page.data) return Promise.resolve();
    return writeDatabase<Page>(client, 'updatePage', { id: page.data.id, title, ifRevision: page.data.revision });
  }
  // Adding a row never asks for a name: the empty row is created at once and its title is typed in place.
  async function addRow(beforeRowId?: string, cells?: Record<string, Value>, title = '') {
    setFailure('');
    try {
      const created = await writeDatabase<ViewRow>(client, 'createRow', { databaseId: database.id, title,
        beforeRowId, cells }, { idempotent: true });
      setNotice(t('workspacePages.database.rowAdded'));
      if (!title) setTitleEdit(created.id);
    } catch (error) { setFailure(errorMessage(error)); }
  }
  // The copy sits right under the row; what is computed or attached (files) is not copied
  function duplicateRow(source: ViewRow, next?: ViewRow) {
    const properties = view ? fields(database, view) : [];
    const cells: Record<string, Value> = {};
    for (const property of properties) {
      if (property.id === 'title' || isComputed(property) || property.kind === 'file') continue;
      const value = source.values[property.id]?.value;
      if (value !== undefined && value !== null) cells[property.id] = value;
    }
    void addRow(next?.id, cells, source.title || t('workspacePages.actions.untitled'));
  }
  async function finishTitle(target: ViewRow, title: string | null, end: TitleEnd) {
    setTitleEdit(undefined);
    if (end !== 'blur') requestAnimationFrame(() => toolbarAdd.current?.focus({ preventScroll: true }));
    if (title === null || title.trim() === target.title.trim()) return;
    try { await updateRow(target, { title: title.trim() }); }
    catch (error) { setFailure(errorMessage(error)); throw error; }
  }
  function beginCell(target: ViewRow, property: Property, anchor: HTMLButtonElement) {
    setRowMenu(null);
    setEditor({ kind: 'cell', row: target, property, anchor });
  }
  const launchEditor = (kind: 'newView' | 'filters' | 'sorts' | 'options' | 'menu') =>
    (event: MouseEvent<HTMLButtonElement>) => setEditor({ kind, anchor: event.currentTarget });
  function completeTransfer(message: string) { setNotice(message); closeEditor(); }
  const namedProperty = (propertyId: string): Property => {
    if (propertyId === 'title') return { ...titleProperty, name: view?.settings.titleName || titleProperty.name };
    return database.properties.find(property => property.id === propertyId) ?? { id: propertyId, name: propertyId, kind: 'text' };
  };
  const conditionChips = data ? [
    ...data.view.settings.filters.map((filter, index) => {
      const property = namedProperty(filter.propertyId);
      const value = filter.op === 'empty' || filter.op === 'not_empty' ? '' : displayValue(property, filter.value ?? null, data.relatedTitles) || t('workspacePages.properties.empty');
      const text = filterChipText(property.name, filter.op, value);
      return { key: `filter-${index}`, kind: 'filters' as const, icon: 'filter', label: text.text, text };
    }),
    ...data.view.settings.sorts.map((sort, index) => {
      const property = namedProperty(sort.propertyId);
      const label = `${property.name} ${sort.direction === 'asc' ? '↑' : '↓'}`;
      return { key: `sort-${index}`, kind: 'sorts' as const, icon: 'sort', label, text: undefined };
    }),
  ] : [];

  function editorContent(open: Editor) {
    if (open.kind === 'newView') return <NewView database={database} onSave={async (next, properties) => {
      await saveDefinition(properties, [...database.views, next]);
      selectView(next.id, true);
      open.anchor.focus({ preventScroll: true });
    }} />;
    if (open.kind === 'property') return <PropertyEditor client={client} database={database} property={open.property} initialKind={open.initialKind}
      onSave={saveProperty} />;
    if (open.kind === 'cell') {
      const target = rowData?.id === open.row.id ? rowData : data?.rows.find(item => item.id === open.row.id) ?? open.row;
      // The column as it is now: an option created or edited from this cell (or by someone else) shows at once
      const property = database.properties.find(item => item.id === open.property.id) ?? open.property;
      const choices = property.kind === 'select' || property.kind === 'multi_select';
      const historyKey = client.pageHost ? client.pageHost.id + '/' + database.id : database.id;
      return <CellEditor client={client} pageId={target.id} database={database} property={property} cell={target.values[property.id]}
        titles={target === rowData ? rowData.relatedTitles : data?.relatedTitles ?? {}} people={peopleSuggestions(database, historyKey, data ?? undefined)}
        instant={property.kind === 'select' || property.kind === 'multi_select' || property.kind === 'relation'} onInstantClose={() => closeEditor()}
        onSave={async value => {
          const plusPerson = property.kind === 'person' && capabilities.propertyKinds !== undefined;
          if (!plusPerson || value !== (target.values[property.id]?.value ?? null)) {
            await updateRow(target, { cells: { [property.id]: value } });
          }
          if (property.kind === 'person' && !plusPerson) rememberPerson(historyKey, value);
          // A list of several picks stays open (each pick is saved at once); Esc or a click outside closes it
          if (!(property.kind === 'multi_select' || property.kind === 'relation' && property.multiple)) closeEditor();
        }} onOptions={choices && changeAllowed(capabilities) ? options => saveDefinition(
          database.properties.map(item => item.id === property.id ? { ...property, options } as Property : item), database.views) : undefined} />;
    }
    if (open.kind === 'menu') return <div className="workspace-db-menu">
      {onShare && <Action icon="person" label={t('workspacePages.sharing.title')} onClick={() => {
        closeEditor();
        onShare();
      }}>{t('workspacePages.sharing.title')}</Action>}
      {block && onOpenDatabase && <Action icon="expand" label={t('workspacePages.database.openFull')} onClick={() => {
        closeEditor(false); onOpenDatabase({ databaseId: database.id, viewId: active });
      }}>{t('workspacePages.actions.openFull')}</Action>}
      <Action icon="plus" label={t('workspacePages.properties.add')} onClick={() => setEditor({ kind: 'property', anchor: open.anchor })}>
        {t('workspacePages.properties.add')}
      </Action>
      {data && capabilities.transfer !== false && <>
        <Action icon="upload" label={t('workspacePages.transfer.importTitle')} onClick={() => setEditor({ kind: 'import', anchor: open.anchor })}>{t('workspacePages.transfer.importTitle')}</Action>
        <Action icon="download" label={t('workspacePages.transfer.exportTitle')} onClick={() => setEditor({ kind: 'export', anchor: open.anchor })}>{t('workspacePages.transfer.exportTitle')}</Action>
      </>}
    </div>;
    if (open.kind === 'deleteView') return <EditorForm label={t('workspacePages.views.confirmDeleteButton')} onBack={() => closeEditor()}
      onSave={async () => { await deleteView(open.view); closeEditor(false); }}>
      <div className="workspace-db-change-confirm" tabIndex={-1}>
        <h3>{t('workspacePages.views.confirmDeleteTitle', { name: open.view.name })}</h3>
        <p>{t('workspacePages.properties.cannotUndo')}</p>
      </div>
    </EditorForm>;
    if (!data) return null;
    if (open.kind === 'filters') return <Filters client={client} data={data}
      onSave={filters => saveView({ ...data.view, settings: { ...data.view.settings, filters } })} />;
    if (open.kind === 'sorts') return <Sorts data={data}
      onSave={sorts => saveView({ ...data.view, settings: { ...data.view.settings, sorts } })} />;
    if (open.kind === 'options') return <ViewOptions data={data} onSave={async (next, properties) => {
      if (!properties) return saveView(next);
      await saveDefinition(properties, database.views.map(item => item.id === next.id ? next : item));
      closeEditor();
    }} />;
    if (open.kind === 'import') return <ImportData client={client} data={data} name={name}
      parentId={heading?.parentId ?? page.data?.parentId ?? null} onComplete={completeTransfer} />;
    if (open.kind === 'export') return <ExportData client={client} data={data} name={name} onComplete={completeTransfer} />;
    return null;
  }

  // ∧ ∨ follow the order on screen (the layout reports it); a calendar, or a row the layout does not draw, falls back to the view's order
  const listed = data?.rows.map(item => item.id) ?? [];
  const orderedRows = shownOrder && rowId && shownOrder.includes(rowId) ? shownOrder : listed;
  const rowIndex = rowId ? orderedRows.indexOf(rowId) : -1;
  const stepRow = (step: number) => {
    const next = orderedRows[rowIndex + step];
    if (next) setRowId(next);
  };
  const rowPaneSpec: RightPaneSpec | null = rowId ? {
    kind: 'row',
    label: rowData ? rowTitle(rowData.title) : t('workspacePages.database.row'),
    actions: <>
      <Action icon="chevronUp" label={t('workspacePages.database.previousRow')} disabled={rowIndex <= 0} onClick={() => stepRow(-1)} />
      <Action icon="chevron" label={t('workspacePages.database.nextRow')} disabled={rowIndex < 0 || rowIndex >= orderedRows.length - 1} onClick={() => stepRow(1)} />
      <span className="grow" />
      {shareRow && <DatabaseButton className="workspace-db-share" onClick={shareRow}>{t('workspacePages.sharing.title')}</DatabaseButton>}
      {onMenuForRow(rowId) && <Action icon="moreH" label={t('workspacePages.pages.pageActions')} aria-haspopup="menu" aria-expanded={rowMenu?.id === rowId}
        onClick={event => openRowMenu(rowId, below(event.currentTarget), event.currentTarget)} />}
      <Action icon="expand" className="wp-right-pane-expand" label={expanded ? t('workspacePages.database.moveRowToSide') : t('workspacePages.database.openRowFull')}
        onClick={() => {
          if (!route) setExpanded(!expanded);
          else if (initialRowId) route.toSide(database.id, rowId);
          else if (expanded) route.back();
          else route.open(rowId);
        }} />
    </>,
    onClose: closeRow,
    closeLabel: t('workspacePages.database.closeRow'),
    closeWithBack: true,
    backLabel: name,
    forceFull: expanded,
    focusClose: true,
    className: 'wp-right-pane-row workspace-db',
  } : null;

  function onMenuForRow(target: string) {
    return removeRow && target === rowId;
  }

  return <CapabilitiesContext.Provider value={capabilities}><section className="workspace-db" data-display={display} aria-label={name}>
    {display === 'full' && <header className="wp-top" inert={Boolean(overlay)}>
      {listOpener}{onBack && <Action icon="back" label={t('workspacePages.actions.previousPage')} onClick={onBack} />}
      <strong className={client.pageHost ? 'wp-host-location' : undefined}>{client.pageHost && <PageIcon name="monitor" />}{heading?.parent ?? client.pageHost?.name ?? name}
        {client.pageHost?.offline && <small className="wp-offline">{t('workspacePages.pages.offline')}</small>}</strong>
      <BackToChat />
      {onShare && <Button type="button" className="btn" onClick={onShare}>{t('workspacePages.sharing.title')}</Button>}
      {(onDelete || onShare || onCopyLink) && <Action icon="more" label={t('workspacePages.pages.pageActions')} aria-haspopup="menu" aria-expanded={Boolean(pageMenu)}
        onClick={event => setPageMenu({ anchor: below(event.currentTarget), opener: event.currentTarget })} />}
    </header>}
    {pageMenu && (onDelete || onShare || onCopyLink) && <PageMenu onShare={onShare} onCopyLink={onCopyLink} state={pageMenu} onClose={() => setPageMenu(null)}
      onDelete={onDelete && (() => { setPageMenu(null); onDelete(); })} />}
    {rowMenu && removeRow && <PageMenu state={rowMenu} onClose={() => setRowMenu(null)} onDelete={() => deleteRow(rowMenu.id)} />}
    {!frozen && tabMenu && tabMenuView && <Menu label={t('workspacePages.views.menu', { name: tabMenuView.name })} anchor={tabMenu.anchor} opener={tabMenu.opener}
      onClose={() => setTabMenu(undefined)} items={[
        { label: t('workspacePages.views.rename'), icon: <Icon name="pencil" />, onClick: () => { setTabMenu(undefined); setRenamingView(tabMenuView.id); } },
        { label: t('workspacePages.views.duplicate'), icon: <Icon name="copy" />, onClick: () => { setTabMenu(undefined); void duplicateView(tabMenuView); } },
        ...(capabilities.viewDelete !== true ? [] : [{ label: t('workspacePages.views.delete'), icon: <Icon name="trash" />, danger: true,
          disabled: database.views.length < 2, onClick: () => {
            const anchor = tabMenu.opener instanceof HTMLButtonElement ? tabMenu.opener : toolbarAdd.current;
            if (anchor) setEditor({ kind: 'deleteView', view: tabMenuView, anchor });
          } }]),
      ]} />}
    {!frozen && viewPicker && <Menu label={t('workspacePages.views.title')} anchor={viewPicker.anchor} opener={viewPicker.opener}
      onClose={() => setViewPicker(undefined)} items={database.views.map(item => ({
        label: item.name, icon: <Icon name={item.kind} />, onClick: () => { setViewPicker(undefined); selectView(item.id); },
      }))} />}
    {display === 'full' && banner}
    <div className="workspace-db-split">
      <div className="workspace-db-main" data-offline={frozen || undefined} inert={Boolean(overlay || frozen)}>
        <div className="workspace-db-content">
          <div className="workspace-db-heading">
            {title === undefined ? <LoadState error={page.error} retry={page.retry} /> :
              <PageTitleField heading={display === 'full' ? 'h1' : 'h2'} value={title}
                autoFocus={focusTitle || heading?.autoFocus} undoPage={Boolean(focusTitle)} onBlur={heading?.onBlur} label={t('workspacePages.database.name')}
                placeholder={databaseTitle('')} readOnly={client.readOnly} onDraft={heading?.onDraft}
                onCommit={async title => {
                  setFailure('');
                  try { await saveDatabaseTitle(title); }
                  catch (error) { setFailure(errorMessage(error)); throw error; }
                }} />}
            {display === 'linked' && <span className="workspace-db-linked">
              <Icon name="relation" /><span className="workspace-db-visually-hidden">{t('workspacePages.views.linked')}</span>
            </span>}
            {onOpenDatabase && block && <Action icon="expand" label={t('workspacePages.actions.openFull')}
              className="workspace-db-expand" onClick={() => onOpenDatabase({ databaseId: database.id, viewId: active })} />}
          </div>
          <div className="workspace-db-toolbar">
            {view && <Action icon={view.kind} className="workspace-db-view-picker" label={t('workspacePages.views.title')} aria-haspopup="menu" aria-expanded={Boolean(viewPicker)}
              onClick={event => setViewPicker({ anchor: below(event.currentTarget), opener: event.currentTarget })}>
              {view.name}<Icon name="chevron" />
            </Action>}
            <TabList className="workspace-db-view-tabs" aria-label={t('workspacePages.views.title')} ref={tabStrip} onScroll={measureTabs}
              data-fade-start={tabEdges.start || undefined} data-fade-end={tabEdges.end || undefined}>
              {database.views.map((item, index) => renamingView === item.id
                ? <span key={item.id} className="workspace-db-tab-rename"><Icon name={item.kind} />
                  <DatabaseInput autoFocus defaultValue={item.name} maxLength={256} aria-label={t('workspacePages.views.name')}
                    onFocus={event => event.currentTarget.select()}
                    onKeyDown={event => {
                      if (event.key !== 'Enter' && event.key !== 'Escape') return;
                      if (isComposingKey(event.nativeEvent)) return;
                      event.preventDefault();
                      event.stopPropagation();
                      void renameView(item, event.key === 'Enter' ? event.currentTarget.value : null);
                    }}
                    onBlur={event => { if (renamingView === item.id) void renameView(item, event.currentTarget.value); }} /></span>
                : <Action key={item.id} id={`${id}-tab-${item.id}`} icon={item.kind}
                label={item.name} role="tab" aria-controls={`${id}-view`} aria-selected={item.id === active}
                aria-haspopup={client.readOnly ? undefined : 'menu'} aria-expanded={client.readOnly || item.id !== active ? undefined : tabMenu?.id === item.id}
                tabIndex={item.id === active ? 0 : -1} ref={node => {
                  if (node) tabRefs.current.set(item.id, node); else tabRefs.current.delete(item.id);
                }} onClick={event => {
                  // Pressing the tab already shown opens its menu (rename, duplicate, delete)
                  if (item.id === active && !client.readOnly) {
                    const opener = event.currentTarget;
                    setTabMenu(current => current?.id === item.id ? undefined : { id: item.id, anchor: { x: opener.getBoundingClientRect().left, y: opener.getBoundingClientRect().bottom + 4 }, opener });
                  } else selectView(item.id);
                }}
                onContextMenu={client.readOnly ? undefined : event => {
                  event.preventDefault();
                  setTabMenu({ id: item.id, anchor: { x: event.clientX, y: event.clientY }, opener: event.currentTarget });
                }}
                onKeyDown={event => keyOnTab(event, index)}>{item.name}</Action>)}
            </TabList>
            {(!client.readOnly || frozen) && <><Action icon="plus" className="workspace-db-add-view" label={t('workspacePages.views.add')} aria-haspopup="dialog" aria-expanded={editor?.kind === 'newView'}
              onClick={launchEditor('newView')} />
            <div className="workspace-db-tools" role="group" aria-label={t('workspacePages.views.settings')}>
              <Action icon="filter" label={t('workspacePages.views.filter')} disabled={!data} data-active={!!view?.settings.filters.length || undefined}
                aria-haspopup="dialog" aria-expanded={editor?.kind === 'filters'} onClick={launchEditor('filters')} />
              <Action icon="sort" label={t('workspacePages.views.sort')} disabled={!data} data-active={!!view?.settings.sorts.length || undefined}
                aria-haspopup="dialog" aria-expanded={editor?.kind === 'sorts'} onClick={launchEditor('sorts')} />
              <Action icon="properties" label={t('workspacePages.views.visibility')} disabled={!data}
                aria-haspopup="dialog" aria-expanded={editor?.kind === 'options'} onClick={launchEditor('options')} />
              <Action icon="more" label={t('workspacePages.database.actions')} aria-haspopup="dialog"
                aria-expanded={['menu', 'import', 'export'].includes(editor?.kind ?? '')} onClick={launchEditor('menu')} />
              <Action ref={toolbarAdd} icon="plus" label={t('workspacePages.actions.new')} className="workspace-db-primary" disabled={!view}
                onClick={() => void addRow(view?.kind === 'table' && data && !view.settings.sorts.length && !view.settings.groupBy ? data.rows[0]?.id : undefined)}>{t('workspacePages.actions.new')}</Action>
            </div></>}
          </div>
          {conditionChips.length > 0 && <div className="workspace-db-condition-chips" aria-label={t('workspacePages.views.condition')}>
            {conditionChips.map(chip => <DatabaseButton key={chip.key} className="workspace-db-condition-chip" aria-haspopup="dialog"
              aria-expanded={editor?.kind === chip.kind} aria-label={t('workspacePages.views.editCondition', { condition: chip.label })}
              onClick={event => setEditor({ kind: chip.kind, anchor: event.currentTarget })}>
              <Icon name={chip.icon} /><span>{chip.text
                ? <>{chip.text.name}{chip.text.separator}{chip.text.operator && <>{chip.text.operator} </>}{chip.text.value && <b>{chip.text.value}</b>}</>
                : chip.label}</span>
            </DatabaseButton>)}
          </div>}
          <div role="status" className="workspace-db-visually-hidden">{notice}</div>
          {failure && <p role="alert">{failure}</p>}
          {rowError && recovery && <p role="alert" className="wp-error">{rowTitle(rowError.title)} {recovery.error(rowError.id)}{' '}
            {!client.readOnly && <Button type="button" onClick={() => recovery.retry(rowError.id)}>{t('workspacePages.actions.retry')}</Button>}</p>}
          {active && <TabPanel id={`${id}-view`} aria-labelledby={`${id}-tab-${active}`}>
            {data ? <ViewLayout key={data.view.id} onOrder={reportOrder} data={data} selected={rowId} readOnly={client.readOnly && !frozen} rowMenu={rowMenuOf} titleEdit={titleEdit} finishTitle={finishTitle}
              openRow={(target, event) => openRow(target.id, event.currentTarget)} openCell={beginCell} createRow={(...input) => void addRow(...input)}
              openProperty={(property, anchor, initialKind) => setEditor({ kind: 'property', property, anchor, initialKind })}
              updateRow={async (target, patch) => {
                setFailure('');
                try { await updateRow(target, patch); setNotice(t('workspacePages.database.rowMoved')); }
                catch (error) { setFailure(errorMessage(error)); throw error; }
              }}
              rowOps={client.readOnly ? undefined : {
                remove: target => deleteRow(target.id),
                duplicate: (target, next) => duplicateRow(target, next),
                copyLink: onCopyRowLink && (target => onCopyRowLink(target.id)),
                canRemove: Boolean(removeRow),
              }}
              columnOps={{
                hide: property => void hideColumn(property), remove: property => void removeColumn(property),
                insert: (property, direction) => insertColumn(property, direction).catch(error => { setFailure(errorMessage(error)); return undefined; }),
                sort: (property, direction) => void sortColumn(property, direction),
                filter: anchor => setEditor({ kind: 'filters', anchor: anchor as HTMLButtonElement }),
                add: kind => addColumn(kind).catch(error => { setFailure(errorMessage(error)); return undefined; }),
                rename: (property, name) => void saveProperty({ ...property, name }).catch(error => setFailure(errorMessage(error))),
              }}
              client={client} saveOptions={saveOptions} reportError={setFailure}
              resizeColumn={(propertyId, width) => {
                setFailure('');
                void saveView({ ...data.view, settings: { ...data.view.settings,
                  columnWidths: { ...data.view.settings.columnWidths, [propertyId]: width },
                } }).catch(error => setFailure(errorMessage(error)));
              }}
              reorderColumn={async (propertyId, to) => {
                setFailure('');
                try { await reorderColumn(data, propertyId, to); setNotice(t('workspacePages.database.columnMoved')); }
                catch (error) { setFailure(errorMessage(error)); throw error; }
              }} />
              : query.data === null ? <p role="status">{t('workspacePages.views.unavailable')}</p>
              : <LoadState error={query.error} retry={query.retry} />}
          </TabPanel>}
        </div>
      </div>
      {rowId && rowPaneSpec && <RightPanePortal owner={paneOwner} spec={rowPaneSpec}>
        <RowShareRegisterContext.Provider value={registerRowShare}>
          <RowDetail key={rowId} client={client} pageId={rowId} database={database} view={data ?? undefined}
            onGoto={target => {
              if (expanded && route) route.open(target, Boolean(initialRowId));
              setRowId(target);
            }}
            row={rowData} error={row.error} retry={row.retry} onCell={beginCell}
            renderRowPage={renderRowPage} updateTitle={async (target, title) => {
              setFailure('');
              try { await updateRow(target, { title }); }
              catch (error) { setFailure(errorMessage(error)); throw error; }
            }} />
        </RowShareRegisterContext.Provider>
      </RightPanePortal>}
    </div>
    {!frozen && editor && <DatabasePopover key={editor.kind} anchor={editor.anchor} label={editorNames[editor.kind]}
      modal={editor.kind === 'import'} onClose={closeEditor}>
      {editorContent(editor)}
    </DatabasePopover>}
  </section></CapabilitiesContext.Provider>;
}

function RowDetail({ client, pageId, database, view, onGoto, row, error, retry, onCell, updateTitle, renderRowPage }: SharedProps & {
  pageId: string; database: Database; row?: RowData; error: unknown; retry: () => void;
  /** The rows of the view on screen: with sub-items, the opened row lists its children */
  view?: ViewData; onGoto: (rowId: string) => void;
  onCell: (row: ViewRow, property: Property, trigger: HTMLButtonElement) => void;
  updateTitle: (row: ViewRow, title: string) => Promise<unknown>;
}) {
  const titleId = useId();
  const [showEmpty, setShowEmpty] = useState(false);
  const empty = (property: Property, target: RowData) => {
    const value = target.values[property.id]?.value;
    if (property.kind === 'boolean') return false;
    return value == null || value === '' || (Array.isArray(value) && value.length === 0);
  };
  const field = (property: Property, target: RowData) => <div key={property.id} className="wp-right-pane-field">
    <dt><Icon name={propertyIcon(property)} /><span>{property.name}</span></dt>
    <dd><PropertyCell property={property} cell={target.values[property.id]} titles={target.relatedTitles}
      label={t('workspacePages.actions.openNamed', { name: property.name })}
      onEdit={client.readOnly ? undefined : button => onCell(target, property, button)} /></dd>
  </div>;
  const fullFields = row ? database.properties.filter(property => !empty(property, row)) : [];
  const emptyFields = row ? database.properties.filter(property => empty(property, row)) : [];
  const sub = view && subItemsField(view);
  const parent = sub && row ? parentOf(row, sub.id) : undefined;
  const parentTitle = parent && (view?.rows.find(item => item.id === parent)?.title ?? row?.relatedTitles[parent]);
  return <div className="wp-right-pane-row-doc">
    {parent && parentTitle !== undefined && <div className="wp-right-pane-crumb">
      <DatabaseButton className="wp-right-pane-crumb-button" aria-label={t('workspacePages.database.backToParent', { row: rowTitle(parentTitle) })}
        onClick={() => onGoto(parent)}><Icon name="up" /><span>{rowTitle(parentTitle)}</span></DatabaseButton>
    </div>}
    <PageTitleField id={titleId} heading="h2" value={row?.title ?? ''} label={t('workspacePages.database.rowName')}
      placeholder={t('workspacePages.actions.untitled')} readOnly={client.readOnly || !row}
      onCommit={title => row ? updateTitle(row, title) : undefined} />
    {row ? <>
      {fullFields.length > 0 && <dl className="wp-right-pane-fields">{fullFields.map(property => field(property, row))}</dl>}
      {emptyFields.length > 0 && <>
        <DatabaseButton className="wp-right-pane-empty-toggle" aria-expanded={showEmpty} onClick={() => setShowEmpty(!showEmpty)}>
          <Icon name="forward" />{t('workspacePages.database.emptyProperties', { emptyCount: emptyFields.length })}
        </DatabaseButton>
        {showEmpty && <dl className="wp-right-pane-fields wp-right-pane-empty-fields">{emptyFields.map(property => field(property, row))}</dl>}
      </>}
      {view && <SubItems client={client} view={view} row={row} onGoto={onGoto} />}
      <div className="wp-right-pane-row-body">
        {renderRowPage ? renderRowPage({ pageId }) : <ReadRowPage client={client} pageId={pageId} />}
      </div>
    </> : <LoadState error={error} retry={retry} />}
  </div>;
}

/** The sub-items of the opened row (status and person of each; pressing one opens it) and a field to add one */
function SubItems({ client, view, row, onGoto }: { client: DatabaseClient; view: ViewData; row: RowData; onGoto: (rowId: string) => void }) {
  const [draft, setDraft] = useState<string>();
  const [failure, setFailure] = useState('');
  const sub = subItemsField(view);
  if (!sub) return null;
  const children = view.rows.filter(item => parentOf(item, sub.id) === row.id);
  const status = statusField(view.database, view.view);
  const person = view.database.properties.find(property => property.kind === 'person');
  const progress = progressOf(children, status);
  async function add(title: string, again: boolean) {
    setDraft(again ? '' : undefined);
    if (!title.trim() || !sub) return;
    setFailure('');
    try {
      await writeDatabase(client, 'createRow', { databaseId: view.database.id, title: title.trim(), cells: { [sub.id]: [row.id] } }, { idempotent: true });
    } catch (error) { setFailure(errorMessage(error)); }
  }
  // A row with no sub-items yet offers only the quiet "add"; the list and its count come with the first one
  if (!children.length && draft === undefined) return client.readOnly ? null : <div className="workspace-db-subitems">
    <Action icon="plus" label={t('workspacePages.database.addSubItem', { row: rowTitle(row.title) })} className="workspace-db-subitems-add"
      onClick={() => setDraft('')}>{t('workspacePages.database.addSubItemShort')}</Action>
    {failure && <p role="alert">{failure}</p>}
  </div>;
  return <section className="workspace-db-subitems" aria-label={t('workspacePages.database.subItems')}>
    <h3>{t('workspacePages.database.subItems')}{children.length > 0 && <ProgressCount progress={progress} />}</h3>
    <ul>
      {children.map(child => <li key={child.id}>
        <DatabaseButton aria-label={t('workspacePages.actions.openNamed', { name: rowTitle(child.title) })} onClick={() => onGoto(child.id)}>
          <span>{status && child.values[status.id]?.value != null && <CellValue property={status} cell={child.values[status.id]} titles={view.relatedTitles} compact />}</span>
          <span className="workspace-db-subitem-title">{rowTitle(child.title)}</span>
          <span>{person && child.values[person.id]?.value != null && <CellValue property={person} cell={child.values[person.id]} titles={view.relatedTitles} compact />}</span>
        </DatabaseButton>
      </li>)}
      {draft !== undefined && <li><span className="workspace-db-subitem-draft">
        <DatabaseInput autoFocus value={draft} maxLength={2000} placeholder={t('workspacePages.actions.untitled')}
          aria-label={t('workspacePages.database.subItemName')} onChange={event => setDraft(event.currentTarget.value)}
          onKeyDown={event => {
            if (event.key !== 'Enter' && event.key !== 'Escape') return;
            if (isComposingKey(event.nativeEvent)) return;
            event.preventDefault();
            event.stopPropagation();
            if (event.key === 'Enter') void add(event.currentTarget.value, true);
            else setDraft(undefined);
          }}
          onBlur={event => void add(event.currentTarget.value, false)} />
      </span></li>}
    </ul>
    {!client.readOnly && <Action icon="plus" label={t('workspacePages.database.addSubItem', { row: rowTitle(row.title) })} className="workspace-db-subitems-add"
      onClick={() => setDraft('')}>{t('workspacePages.database.addSubItemShort')}</Action>}
    {failure && <p role="alert">{failure}</p>}
  </section>;
}

function ReadRowPage({ client, pageId }: { client: DatabaseClient; pageId: string }) {
  const page = useDatabaseQuery<Page>(client, 'getPage', { id: pageId });
  function textOf(block: Page['blocks'][number]): string {
    return block.text ?? block.content.map(textOf).join('');
  }
  if (!page.data) return <LoadState error={page.error} retry={page.retry} />;
  return <>{page.data.blocks.map((block, index) => {
    const Tag = block.type === 'heading' ? 'h3' : 'p';
    return <Tag key={String(block.attrs.blockId ?? index)}>{textOf(block)}</Tag>;
  })}</>;
}
