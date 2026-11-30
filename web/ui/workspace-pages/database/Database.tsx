import {
  useEffect, useId, useRef, useState, useSyncExternalStore, type KeyboardEvent, type MouseEvent, type ReactNode,
} from 'react';
import { DelayedWait } from '../../components/DelayedWait';
import { DatabaseButton, DatabaseInput, DatabasePopover } from '../../components/WorkspaceDatabaseControls';
import { Action, EditorForm, Icon } from './controls';
import { ViewLayout } from './Layouts';
import { CellEditor, CellValue, PropertyEditor, propertyIcon } from './Properties';
import { ExportData, ImportData } from './Transfer';
import { Filters, NewView, Sorts, ViewOptions } from './ViewSettings';
import {
  columnWidth, databaseTitle, errorMessage, rowTitle, type BlockLocation, type Database, type Location,
  type Page, type Property, type RowData, type RowPatch, type Value, type View, type ViewData, type ViewRow,
} from './model';
import { useDatabaseQuery, writeDatabase, type DatabaseClient } from './queries';
import './database.css';

type RenderRowPage = (input: { pageId: string }) => ReactNode;
type SharedProps = { client: DatabaseClient; renderRowPage?: RenderRowPage };
export type DatabaseBlockProps = SharedProps & BlockLocation & {
  display?: 'inline' | 'linked' | 'full';
  onOpenDatabase?: (location: Location) => void;
};
export type DatabasePageProps = SharedProps & Location & { onBack?: () => void; listOpener?: ReactNode };
type Editor = { anchor: HTMLButtonElement } & (
  | { kind: 'newView' | 'filters' | 'sorts' | 'options' | 'menu' | 'import' | 'export' | 'name' }
  | { kind: 'property'; property?: Property }
  | { kind: 'cell'; row: ViewRow; property: Property }
  | { kind: 'newRow'; beforeRowId?: string; cells?: Record<string, Value> }
);
const editorNames = {
  newView: 'ビューを追加', filters: '絞り込み', sorts: '並べ替え', options: '表示プロパティとグループ',
  menu: 'データベースの操作', import: '取り込み', export: '書き出し', name: 'データベース名',
  property: 'プロパティの設定', cell: 'セルの内容', newRow: '新規行',
};
const mobileQuery = '(max-width: 700px)';
function subscribeMobile(listener: () => void) {
  const media = matchMedia(mobileQuery);
  media.addEventListener('change', listener);
  return () => media.removeEventListener('change', listener);
}
const mobileSnapshot = () => matchMedia(mobileQuery).matches;

function LoadState({ error, retry }: { error: unknown; retry: () => void }) {
  return error == null ? <DelayedWait label="データベースを読み込み中">読み込み中…</DelayedWait> :
    <div className="workspace-db-state"><p role="alert">{errorMessage(error)}</p>
      <DatabaseButton onClick={retry}>再読み込み</DatabaseButton></div>;
}

export function DatabaseBlock({ client, pageId, blockId, display = 'inline', onOpenDatabase, renderRowPage }: DatabaseBlockProps) {
  const resolved = useDatabaseQuery<ViewData | null>(client, 'resolveView', { pageId, blockId });
  if (resolved.data === null) return <p className="workspace-db-muted" role="status">リンク先のビューを表示できません。</p>;
  if (!resolved.data) return <LoadState error={resolved.error} retry={resolved.retry} />;
  const data = resolved.data;
  return <DatabaseSurface key={JSON.stringify([pageId, blockId, data.database.id, data.view.id])}
    client={client} definition={data.database} preferred={data.view.id}
    block={{ pageId, blockId }} resolved={data} display={display} onOpenDatabase={onOpenDatabase} renderRowPage={renderRowPage} />;
}

export function DatabasePage({ client, databaseId, viewId, onBack, renderRowPage, listOpener }: DatabasePageProps) {
  const definition = useDatabaseQuery<Database>(client, 'getDatabase', { id: databaseId });
  if (!definition.data) return <>{listOpener && <header className="wp-top">{listOpener}</header>}
    <LoadState error={definition.error} retry={definition.retry} /></>;
  return <DatabaseSurface key={JSON.stringify([databaseId, viewId])} client={client}
    definition={definition.data} preferred={viewId} display="full" onBack={onBack}
    renderRowPage={renderRowPage} listOpener={listOpener} />;
}

function NameEditor({ value, label, placeholder, button, onSave }: {
  value: string; label: string; placeholder?: string; button: string; onSave: (name: string) => Promise<unknown>;
}) {
  const [name, setName] = useState(value);
  return <EditorForm label={button} onSave={() => onSave(name.trim())}>
    <label>{label}<DatabaseInput autoFocus value={name} placeholder={placeholder}
      onChange={event => setName(event.currentTarget.value)} /></label>
  </EditorForm>;
}

function DatabaseSurface({ client, definition, preferred, block, resolved, display, onOpenDatabase, onBack, renderRowPage, listOpener }: SharedProps & {
  definition: Database; preferred?: string; display: 'inline' | 'full' | 'linked';
  block?: BlockLocation; resolved?: ViewData; onOpenDatabase?: DatabaseBlockProps['onOpenDatabase']; onBack?: () => void;
  listOpener?: ReactNode;
}) {
  const [selection, setActive] = useState(preferred);
  const active = selection ?? definition.views[0]?.id;
  const [editor, setEditor] = useState<Editor>();
  const [rowId, setRowId] = useState<string>();
  const [expanded, setExpanded] = useState(false);
  const [notice, setNotice] = useState('');
  const [failure, setFailure] = useState('');
  const mobile = useSyncExternalStore(subscribeMobile, mobileSnapshot);
  const focusReturn = useRef<HTMLButtonElement | null>(null);
  const tabRefs = useRef(new Map<string, HTMLButtonElement>());
  const toolbarAdd = useRef<HTMLButtonElement>(null);
  const id = useId();
  const canReuse = resolved?.view.id === active;
  const query = useDatabaseQuery<ViewData | null>(client, block ? 'resolveView' : 'getView', !active || canReuse ? null :
    { ...(block ?? { databaseId: definition.id }), viewId: active });
  const page = useDatabaseQuery<Page>(client, 'getPage', { id: definition.id });
  const row = useDatabaseQuery<RowData>(client, 'getRow', rowId ? { id: rowId, includeValues: true } : null);
  const data = canReuse ? resolved : query.data;
  const database = data?.database ?? definition;
  const view = data?.view ?? database.views.find(item => item.id === active);
  const name = page.data ? databaseTitle(page.data.title) : 'データベース';
  const overlay = rowId && (mobile || expanded);

  function closeEditor(restoreFocus = true) {
    setEditor(undefined);
    if (!restoreFocus || !editor) return;
    const focusAnchor = () => editor.anchor.focus({ preventScroll: true });
    if (editor.kind === 'import') requestAnimationFrame(focusAnchor);
    else focusAnchor();
  }
  function selectView(viewId: string) {
    setActive(viewId);
    setEditor(undefined);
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
  function openRow(pageId: string, trigger: HTMLButtonElement) {
    focusReturn.current = trigger;
    setExpanded(false);
    setRowId(pageId);
  }
  function closeRow() {
    setRowId(undefined);
    setExpanded(false);
    requestAnimationFrame(() => {
      const target = focusReturn.current?.isConnected ? focusReturn.current : toolbarAdd.current;
      target?.focus({ preventScroll: true });
    });
  }
  function saveDefinition(properties: Property[], views: View[]) {
    return writeDatabase(client, 'saveDatabase', { id: database.id, properties, views, ifRevision: database.revision });
  }
  async function saveView(next: View) {
    await saveDefinition(database.properties, database.views.map(item => item.id === next.id ? next : item));
    closeEditor();
  }
  async function saveProperty(next: Property, width?: number) {
    const widths = view && width !== undefined && width !== columnWidth(next.id, view)
      ? { ...view.settings.columnWidths, [next.id]: width } : view?.settings.columnWidths;
    if (next.id === 'title' && view) {
      return saveView({ ...view, settings: { ...view.settings, titleName: next.name || undefined, columnWidths: widths } });
    }
    const exists = database.properties.some(item => item.id === next.id);
    const properties = exists ? database.properties.map(item => item.id === next.id ? next : item) : [...database.properties, next];
    const columns = !exists && view?.settings.columns ? [...view.settings.columns, next.id] : view?.settings.columns;
    const views = database.views.map(item => item.id === view?.id ?
      { ...item, settings: { ...item.settings, columns, columnWidths: widths } } : item);
    await saveDefinition(properties, views);
    closeEditor();
  }
  async function moveColumn(data: ViewData, propertyId: string, direction: -1 | 1) {
    const columns = [...data.columns];
    const from = columns.indexOf(propertyId);
    const to = from + direction;
    if (from < 0 || to < 0 || to >= columns.length) return;
    [columns[from], columns[to]] = [columns[to], columns[from]];
    await saveView({ ...data.view, settings: { ...data.view.settings, columns } });
  }
  async function updateRow(target: ViewRow, patch: RowPatch) {
    return writeDatabase<RowData>(client, 'updateRow', { id: target.id, ifVersion: target.version, ...patch }, { idempotent: true });
  }
  function beginRow(anchor: HTMLButtonElement, beforeRowId?: string, cells?: Record<string, Value>) {
    setEditor({ kind: 'newRow', anchor, beforeRowId, cells });
  }
  function beginCell(target: ViewRow, property: Property, anchor: HTMLButtonElement) {
    setEditor({ kind: 'cell', row: target, property, anchor });
  }
  const launchEditor = (kind: 'newView' | 'filters' | 'sorts' | 'options' | 'menu') =>
    (event: MouseEvent<HTMLButtonElement>) => setEditor({ kind, anchor: event.currentTarget });
  function completeTransfer(message: string) { setNotice(message); closeEditor(); }

  function editorContent(open: Editor) {
    if (open.kind === 'newView') return <NewView database={database} onSave={async (next, properties) => {
      await saveDefinition(properties, [...database.views, next]);
      selectView(next.id);
      open.anchor.focus({ preventScroll: true });
    }} />;
    if (open.kind === 'newRow') return <NameEditor value="" label="行の名前" placeholder="無題" button="追加" onSave={async title => {
      const result = await writeDatabase<ViewRow>(client, 'createRow', { databaseId: database.id, title,
        beforeRowId: open.beforeRowId, cells: open.cells }, { idempotent: true });
      setNotice('行を追加しました。');
      closeEditor();
      if (!open.beforeRowId) openRow(result.id, open.anchor);
    }} />;
    if (open.kind === 'name' && page.data) return <NameEditor value={page.data.title} label="データベース名" button="保存" onSave={async title => {
      await writeDatabase(client, 'updatePage', { id: page.data?.id, title, ifRevision: page.data?.revision });
      closeEditor();
    }} />;
    if (open.kind === 'property') return <PropertyEditor client={client} database={database} property={open.property}
      width={open.property && view?.kind === 'table' ? columnWidth(open.property.id, view) : undefined}
      onSave={saveProperty} onMove={open.property && data ? direction => moveColumn(data, open.property!.id, direction) : undefined} />;
    if (open.kind === 'cell') {
      const target = row.data?.id === open.row.id ? row.data : data?.rows.find(item => item.id === open.row.id) ?? open.row;
      return <CellEditor client={client} property={open.property} cell={target.values[open.property.id]}
        titles={target === row.data ? row.data.relatedTitles : data?.relatedTitles ?? {}} onSave={async value => {
          await updateRow(target, { cells: { [open.property.id]: value } }); closeEditor();
        }} />;
    }
    if (open.kind === 'menu') return <div className="workspace-db-menu">
      {block && onOpenDatabase && <Action icon="expand" label="データベースを全面で開く" onClick={() => {
        closeEditor(false); onOpenDatabase({ databaseId: database.id, viewId: active });
      }}>全面で開く</Action>}
      {page.data && <Action icon="text" label="データベース名を変更" onClick={() => setEditor({ kind: 'name', anchor: open.anchor })}>
        名前を変更
      </Action>}
      <Action icon="plus" label="プロパティを追加" onClick={() => setEditor({ kind: 'property', anchor: open.anchor })}>
        プロパティを追加
      </Action>
      {data && <>
        <Action icon="upload" label="取り込み" onClick={() => setEditor({ kind: 'import', anchor: open.anchor })}>取り込み</Action>
        <Action icon="download" label="書き出し" onClick={() => setEditor({ kind: 'export', anchor: open.anchor })}>書き出し</Action>
      </>}
    </div>;
    if (!data) return null;
    if (open.kind === 'filters') return <Filters client={client} data={data}
      onSave={filters => saveView({ ...data.view, settings: { ...data.view.settings, filters } })} />;
    if (open.kind === 'sorts') return <Sorts data={data}
      onSave={sorts => saveView({ ...data.view, settings: { ...data.view.settings, sorts } })} />;
    if (open.kind === 'options') return <ViewOptions data={data} onSave={saveView} />;
    if (open.kind === 'import') return <ImportData client={client} data={data} name={name}
      parentId={page.data?.parentId ?? null} onComplete={completeTransfer} />;
    if (open.kind === 'export') return <ExportData client={client} data={data} name={name} onComplete={completeTransfer} />;
    return null;
  }

  return <section className="workspace-db" data-display={display} aria-label={name}>
    {display === 'full' && <header className="wp-top" inert={Boolean(overlay)}>
      {listOpener}{onBack && <Action icon="back" label="前のページへ戻る" onClick={onBack} />}<strong>{name}</strong>
    </header>}
    <div className="workspace-db-split" data-split={Boolean(rowId && !overlay) || undefined}>
      <div className="workspace-db-main" inert={Boolean(overlay)}>
        <div className="workspace-db-content">
          <div className="workspace-db-heading">
            {!page.data ? <LoadState error={page.error} retry={page.retry} /> :
              display === 'full' ? <h1>{name}</h1> : <h2>{name}</h2>}
            {display === 'linked' && <span className="workspace-db-linked">
              <Icon name="relation" /><span className="workspace-db-visually-hidden">リンクしたビュー</span>
            </span>}
            {onOpenDatabase && block && <Action icon="expand" label="全面で開く"
              className="workspace-db-expand" onClick={() => onOpenDatabase({ databaseId: database.id, viewId: active })} />}
          </div>
          <div className="workspace-db-toolbar">
            <div className="workspace-db-view-tabs" role="tablist" aria-label="ビュー">
              {database.views.map((item, index) => <Action key={item.id} id={`${id}-tab-${item.id}`} icon={item.kind}
                label={item.name} role="tab" aria-controls={`${id}-view`} aria-selected={item.id === active}
                tabIndex={item.id === active ? 0 : -1} ref={node => {
                  if (node) tabRefs.current.set(item.id, node); else tabRefs.current.delete(item.id);
                }} onClick={() => selectView(item.id)} onKeyDown={event => keyOnTab(event, index)}>{item.name}</Action>)}
            </div>
            <Action icon="plus" label="ビューを追加" aria-haspopup="dialog" aria-expanded={editor?.kind === 'newView'}
              onClick={launchEditor('newView')} />
            <div className="workspace-db-tools" role="group" aria-label="ビューの設定">
              <Action icon="filter" label="絞り込み" disabled={!data} data-active={!!view?.settings.filters.length || undefined}
                aria-haspopup="dialog" aria-expanded={editor?.kind === 'filters'} onClick={launchEditor('filters')} />
              <Action icon="sort" label="並べ替え" disabled={!data} data-active={!!view?.settings.sorts.length || undefined}
                aria-haspopup="dialog" aria-expanded={editor?.kind === 'sorts'} onClick={launchEditor('sorts')} />
              <Action icon="properties" label="表示プロパティとグループ" disabled={!data}
                aria-haspopup="dialog" aria-expanded={editor?.kind === 'options'} onClick={launchEditor('options')} />
              <Action icon="more" label="データベースの操作" aria-haspopup="dialog"
                aria-expanded={['menu', 'import', 'export', 'name'].includes(editor?.kind ?? '')} onClick={launchEditor('menu')} />
              <Action ref={toolbarAdd} icon="plus" label="新規" className="workspace-db-primary" disabled={!view}
                onClick={event => beginRow(event.currentTarget)}>新規</Action>
            </div>
          </div>
          <div role="status" className="workspace-db-visually-hidden">{notice}</div>
          {failure && <p role="alert">{failure}</p>}
          {active && <div role="tabpanel" id={`${id}-view`} aria-labelledby={`${id}-tab-${active}`}>
            {data ? <ViewLayout key={data.view.id} data={data} selected={rowId}
              openRow={(target, event) => openRow(target.id, event.currentTarget)} openCell={beginCell} createRow={beginRow}
              openProperty={(property, anchor) => setEditor({ kind: 'property', property, anchor })}
              updateRow={async (target, patch) => {
                setFailure('');
                try { await updateRow(target, patch); setNotice('行を移動しました。'); }
                catch (error) { setFailure(errorMessage(error)); throw error; }
              }}
              resizeColumn={(propertyId, width) => {
                setFailure('');
                void saveView({ ...data.view, settings: { ...data.view.settings,
                  columnWidths: { ...data.view.settings.columnWidths, [propertyId]: width },
                } }).catch(error => setFailure(errorMessage(error)));
              }} />
              : query.data === null ? <p role="status">このビューを表示できません。</p>
              : <LoadState error={query.error} retry={query.retry} />}
          </div>}
        </div>
      </div>
      {rowId && <RowDetail key={rowId} client={client} pageId={rowId} database={database} name={name}
        row={row.data} error={row.error} retry={row.retry} overlay={Boolean(overlay)} mobile={mobile} expanded={expanded}
        onExpand={() => setExpanded(!expanded)} onClose={closeRow} onCell={beginCell}
        renderRowPage={renderRowPage} updateTitle={(target, title) => updateRow(target, { title })} />}
    </div>
    {editor && <DatabasePopover key={editor.kind} anchor={editor.anchor} label={editorNames[editor.kind]}
      modal={editor.kind === 'import'} onClose={closeEditor}>
      {editorContent(editor)}
    </DatabasePopover>}
  </section>;
}

function RowDetail({ client, pageId, database, name, row, error, retry, overlay, mobile, expanded, onExpand,
  onClose, onCell, updateTitle, renderRowPage }: SharedProps & {
    pageId: string; database: Database; name: string; row?: RowData; error: unknown; retry: () => void;
    overlay: boolean; mobile: boolean; expanded: boolean; onExpand: () => void; onClose: () => void;
    onCell: (row: ViewRow, property: Property, trigger: HTMLButtonElement) => void;
    updateTitle: (row: ViewRow, title: string) => Promise<unknown>;
  }) {
  const titleId = useId();
  const close = useRef<HTMLButtonElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const [editing, setEditing] = useState(false);
  useEffect(() => { close.current?.focus({ preventScroll: true }); }, []);
  return <aside className="workspace-db-detail" data-overlay={overlay || undefined}
    role={overlay ? 'dialog' : undefined} aria-modal={overlay || undefined} aria-labelledby={titleId}
    onKeyDown={event => {
      if (event.key === 'Escape') { event.stopPropagation(); onClose(); }
      if (event.key === 'Tab' && overlay && event.shiftKey && event.target === close.current) {
        event.preventDefault(); end.current?.focus({ preventScroll: true });
      }
    }} tabIndex={-1}>
    <header className="workspace-db-detail-bar">
      {mobile && <Action icon="back" label="行を閉じる" ref={close} onClick={onClose} />}
      <span>{mobile && row ? rowTitle(row.title) : name}</span>
      {!mobile && <Action icon="close" label="行を閉じる" ref={close} onClick={onClose} />}
      {!mobile && <Action icon="expand" label={expanded ? '右側に戻す' : '行を全面で開く'} onClick={onExpand} />}
    </header>
    <div className="workspace-db-detail-content">
      <h2 id={titleId}>{row ? rowTitle(row.title) : '行の詳細'}</h2>
      {row ? <>
        {editing ? <NameEditor value={row.title} label="行の名前" button="保存" onSave={async title => {
          await updateTitle(row, title); setEditing(false); close.current?.focus({ preventScroll: true });
        }} /> : <Action icon="text" label="行の名前を編集" onClick={() => setEditing(true)} />}
        {database.properties.length > 0 && <dl className="workspace-db-detail-fields">
          {database.properties.map(property => <div key={property.id}>
            <dt><Icon name={propertyIcon(property)} />{property.name}</dt>
            <dd><DatabaseButton className="workspace-db-cell" aria-label={`${property.name}を開く`}
              onClick={event => onCell(row, property, event.currentTarget)}>
              <CellValue property={property} cell={row.values[property.id]} titles={row.relatedTitles} />
            </DatabaseButton></dd>
          </div>)}
        </dl>}
        <div className="workspace-db-row-content">
          {renderRowPage ? renderRowPage({ pageId }) : <ReadRowPage client={client} pageId={pageId} />}
        </div>
      </> : <LoadState error={error} retry={retry} />}
    </div>
    {overlay && <div className="workspace-db-visually-hidden" tabIndex={0} ref={end} onKeyDown={event => {
      if (event.key === 'Tab' && !event.shiftKey) { event.preventDefault(); close.current?.focus({ preventScroll: true }); }
    }} />}
  </aside>;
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
