import { t } from '../../i18n.mjs';
import { useEffect, useState, useSyncExternalStore, type ComponentType, type ReactNode } from 'react';
import { useStore } from 'zustand';
import { Button } from '../components/Controls';
import { Icon } from './Icon';
import { SolidRailIcon } from '../frame/icons';
import type { FrameSectionProps } from '../frame/types';
import { deleteWithUndo, forgetRowDeletion, hasRowDeletion, undoRowDeletion, type Notice } from './delete-page';
import { structureAllowed, usePagesCapabilities } from './database/capabilities';
import { RowRoute } from './database/row-route';
import { PageEditor, type EditorOptions, type RowPage } from './editor/PageEditor';
import { PageLoading } from './PageLoading';
import { BackToChat } from './BackToChat';
import { createPagesStore, retryable, type PagesStore, type SyncState } from './pages-store';
import { createWorkspaceUiStore } from '../data/ui-store.mjs';
import { SearchPalette } from './SearchPalette';
import { TrashBanner } from './TrashBanner';
import { copyPageLink } from './page-link';
import { personalAccess } from '../../plus-personal-access.mjs';
import { StorageBanner } from '../storage/StorageBanner';
import { PageTree } from './tree/PageTree';
import { ShareDialog } from './sharing/ShareDialog';
import { pageName, type Page } from './model';
import type { WorkspaceClient } from './workspace-client';
import { readableUntil } from './workspaces';
import { isPersonalKind } from '../../workspace-key.mjs';
import './pages.css';

// Structural contract shared with AppFrame. The fixture uses the same entry points.
export type PagesSectionProps = FrameSectionProps;
export type PagesAreaOptions = EditorOptions & {
  client: WorkspaceClient;
  subscribeSync?: (pageId: string, onState: (state: SyncState) => void) => (() => void) | void;
  /** The short notice at the bottom of the app (the "元に戻す" after a page is deleted). Without it the page is still deleted, only the notice is skipped. */
  notify?: Notice;
  /** Opens the workspace's sharing policy (settings). The sharing dialog offers it to an admin when the policy forbids something; the dialog never changes the policy itself. Required, so that no caller leaves the admin without the way in. */
  openPolicy: (tenantId?: string) => void;
  /** The guide of what Plus adds opens the sign-in and the payment page through these. Absent: the guide only explains. */
  plusEntrance?: { billing?: () => void };
  location?: import('./pages-store').PageLocation;
};
const noScope = () => undefined;
const noSubscription = () => () => {};

function Document({ id, store, options, navigate, renderRowPage, routeBlock, row, listOpener, onDelete, sharing, active = true }: {
  id: string; store: PagesStore; options: PagesAreaOptions; navigate: (path: string[], target?: { replace?: boolean }) => void;
  renderRowPage: RowPage; routeBlock?: string; row?: boolean; listOpener?: ReactNode; onDelete?: (id: string) => void; active?: boolean; sharing?: boolean;
}) {
  const doc = useStore(store, state => state.docs[id]);
  const creating = useStore(store, state => state.creatingUnder[id]);
  const error = useStore(store, state => state.errors[id] ?? state.errors[creating ?? '']);
  const canRetry = useStore(store, state => retryable(state, id, creating));
  const naming = useStore(store, state => state.focusTitle === id);
  const trash = useStore(store, state => state.trashed[id]);
  useEffect(() => {
    if (!active) return;
    void store.openPage(id);
    const unsubscribe = options.subscribeSync?.(id, state => store.setSyncState(id, state));
    return () => {
      unsubscribe?.();
      store.closePage(id);
    };
  }, [active, id, options, store]);
  // A link from before a move: go to the id the page has now, in place of the old address (going back must not land on it again)
  const moved = useStore(store, state => state.moved[id]);
  useEffect(() => {
    if (moved && active && !row) navigate(routeBlock ? [moved, routeBlock] : [moved], { replace: true });
  }, [moved, active]);
  const [share, setShare] = useState(false);
  const listed = useStore(store, state => state.pages.find(page => page.id === id));
  const Database = options.DatabasePage;
  const page = doc ?? (!row && Database && listed?.kind === 'database' ? listed : undefined);
  const parent = useStore(store, state => state.pages.find(item => item.id === page?.parentId));
  // A page kept on this PC is read and written through the client bound to it, and has no sharing or comments
  const onPc = useStore(store, state => !!state.keptOn && state.keptOn !== 'plus');
  const client = store.screenClient();
  const switcher = store.client.workspaces;
  const workspace = useSyncExternalStore(switcher?.subscribe ?? noSubscription, () => switcher?.subscribe ? switcher.getState() : undefined);
  const currentWorkspace = workspace?.items?.find(item => item.id === workspace.current);
  const expiredPersonal = Boolean(!onPc && isPersonalKind(currentWorkspace?.kind) && currentWorkspace?.deleteAt);
  const expiredAt = expiredPersonal ? Date.parse(currentWorkspace?.deleteAt ?? '') : Number.NaN;
  const withoutContract = expiredPersonal && Number.isFinite(expiredAt) && expiredAt <= Date.now();
  const readOnlyUntil = expiredPersonal && !withoutContract ? readableUntil(currentWorkspace?.deleteAt ?? '') : undefined;
  // The tree already knows which pages are databases. Their views need no body, only the completed creation.
  if (row && !doc && !error) return null;
  if (!page || (creating && page.kind === 'database' && Database)) return error
    ? <>{listOpener && <header className="wp-top">{listOpener}<BackToChat /></header>}<div className="wp-empty" role="alert">{error} {canRetry && <Button type="button" onClick={() => store.retry(id)}>{t('workspacePages.actions.retry')}</Button>}</div></>
    : <PageLoading listOpener={listOpener} title={listed ? pageName(listed) : undefined} storage={options.storage} />;
  // Everyone who can open the page can open the dialog: with full access it changes the sharing, otherwise it shows their own permission
  const onShare = sharing && !onPc && !expiredPersonal && (page.access ?? 0) >= 1 ? () => setShare(true) : undefined;
  // A row is a page kept in the place of its database
  const copyLink = (pageId: string) => void copyPageLink(pageId, onPc ? undefined : workspace?.current).then(copied => {
    if (copied) options.notify?.(t('chat.message.linkCopied'));
  }).catch(() => {});
  const dialog = share && onShare && <ShareDialog page={page} client={client} openPolicy={options.openPolicy} onClose={() => setShare(false)} />;
  if (!row && page.kind === 'database' && Database) {
    return <><Database onShare={onShare} client={client} databaseId={id} viewId={routeBlock}
      heading={{ title: page.title, parentId: page.parentId, parent: parent ? pageName(parent) : t('workspacePages.pages.title'), autoFocus: naming,
        onBlur: () => { if (naming) store.setState({ focusTitle: undefined }); }, rename: title => store.rename(id, title) }}
      onBack={() => navigate(page.parentId ? [page.parentId] : [])} renderRowPage={renderRowPage} listOpener={listOpener}
      onCopyLink={() => copyLink(id)} onCopyRowLink={rowId => copyLink(rowId)}
      banner={<>{trash && <TrashBanner store={store} deletion={trash} open={navigate} notify={options.notify} />}{options.storage && <StorageBanner client={options.storage.client} openStorage={options.storage.open} />}</>}
      onDelete={onDelete && (() => onDelete(id))} onDeleteRow={onDelete} />{dialog}</>;
  }
  if (!doc) return null;
  const rowDatabase = !row && Database && doc.kind === 'row' ? doc.parentId : null;
  const editor = <PageEditor onShare={onShare} doc={doc} store={store} options={options} open={navigate} renderRowPage={renderRowPage}
    routeBlock={routeBlock} row={row || Boolean(rowDatabase)} listOpener={listOpener} onDelete={onDelete}
    withoutContract={withoutContract} openPlan={options.plusEntrance?.billing} readOnlyUntil={readOnlyUntil} />;
  if (rowDatabase && Database) return <><Database client={client} databaseId={rowDatabase} initialRowId={id}
    onBack={() => navigate([rowDatabase])} onDeleteRow={onDelete} onCopyRowLink={rowId => copyLink(rowId)} listOpener={listOpener}
    renderRowPage={input => input.pageId === id ? editor : renderRowPage(input)} />{dialog}</>;
  return <>{editor}{dialog}</>;
}

export function createPagesArea(options: PagesAreaOptions): {
  id: 'pages'; label: string; icon: React.ReactNode; providesHeader: true;
  List: ComponentType<PagesSectionProps>; Body: ComponentType<PagesSectionProps>;
} {
  const { client } = options;
  const scope = client.scope;
  const paletteRequests = createWorkspaceUiStore<{ count: number; opener: HTMLElement | null }>({ count: 0, opener: null });
  const askPalette = (opener?: HTMLElement | null) => paletteRequests.setState(state => ({
    count: state.count + 1, opener: opener ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null),
  }));
  let current: { snapshot: unknown; store: PagesStore; version: number } | undefined;
  // The route on screen right now: a delete finishes later, and where to go (or come back to) depends on where the person is by then.
  const route: { path: readonly string[] } = { path: [] };
  const useFollow = (path: readonly string[]) => useEffect(() => { route.path = path; });
  // The page on screen belongs to the workspace it was opened in: when the workspace changes (the person chose another one, or
  // the account behind the host changed) it is closed, and the new workspace's list shows instead. The old page is never drawn
  // against the new workspace, even for the moment before the address changes (it is not there, and would show as missing).
  // Both the list and the body watch, because either may be the one on screen.
  const opened = { page: '', version: 0, closed: 0 };
  /** The path to draw: the one asked for, or none while a page opened in an earlier workspace is still in the address. */
  function useOpenPath(version: number, path: readonly string[], navigate: (path: string[]) => void) {
    let stale = false;
    if (!client.workspaces || !path.length) opened.page = '';
    else if (path[0] !== opened.page) Object.assign(opened, { page: path[0], version });
    else stale = opened.version !== version;
    useEffect(() => {
      if (!stale || opened.closed === version) return;
      opened.closed = version;
      navigate([]);
    }, [stale, version]);
    return stale ? [] : path;
  }
  // Only the tree offers confirmed cleanup during personal billing grace.
  const remove = (store: PagesStore, navigate: (path: string[]) => void, structure: boolean) => !structure ? undefined : (id: string) => {
    void deleteWithUndo({ store, id, getPath: () => route.path, open: navigate, notify: options.notify });
  };
  function usePages() {
    const snapshot = useSyncExternalStore(scope?.subscribe ?? noSubscription, scope?.getSnapshot ?? noScope);
    if (!current || !Object.is(snapshot, current.snapshot)) {
      const scoped: WorkspaceClient = {
        scope,
        workspaces: client.workspaces,
        readOnly: client.readOnly,
        ...(client.places ? { places: true } : {}),
        ...(client.live ? { live: client.live } : {}),
        request(operation, input, requestOptions) {
          if (!Object.is(snapshot, scope?.getSnapshot())) {
            return Promise.reject(new DOMException('Workspace scope changed', 'AbortError'));
          }
          return client.request(operation, input, requestOptions);
        },
      };
      current = { snapshot, store: createPagesStore(scoped, options.location), version: (current?.version ?? 0) + 1 };
    }
    const { store } = current;
    useEffect(() => {
      if (!client.places) return;
      const refresh = () => { void store.refreshLocation(); };
      if (store.getState().keptOn || store.getState().treeError) refresh();
      window.addEventListener('pleiad:place-changed', refresh);
      // Switching workspaces reconnects the socket, and until it is back the screen cannot ask where the personal pages are kept
      document.addEventListener('pleiad:workspace-switched', refresh);
      return () => {
        window.removeEventListener('pleiad:place-changed', refresh);
        document.removeEventListener('pleiad:workspace-switched', refresh);
      };
    }, [store]);
    return current;
  }
  function List({ path, navigate, closeList }: PagesSectionProps) {
    const { store, version } = usePages();
    const capabilities = usePagesCapabilities(store.client);
    const structure = structureAllowed(capabilities);
    useFollow(path);
    const shown = useOpenPath(version, path, navigate);
    const [share, setShare] = useState<{ version: number; page: Page }>();
    return <><PageTree key={version}
      onShare={capabilities.sharing ? page => setShare({ version, page }) : undefined} store={store} path={shown} open={next => { navigate(next); closeList(); }}
      personalCleanup={Boolean(client.readOnly && personalAccess()?.readOnly)}
      onDelete={remove(store, navigate, structure)} onOpenSearch={() => askPalette()} notify={options.notify} />
      {share?.version === version && capabilities.sharing && <ShareDialog page={share.page} client={store.client} openPolicy={options.openPolicy} onClose={() => setShare(undefined)} />}</>;
  }
  function Body({ path, navigate, active, listOpener, closeList }: PagesSectionProps) {
    const paletteRequest = useStore(paletteRequests, state => state.count);
    const paletteOpener = useStore(paletteRequests, state => state.opener);
    const [palette, setPalette] = useState(false);
    useEffect(() => { if (paletteRequest) setPalette(true); }, [paletteRequest]);
    useEffect(() => {
      if (active === false) return;
      function keys(event: globalThis.KeyboardEvent) {
        // The editor answers Ctrl+K with a selection first (the link window); the search window is for what it left alone.
        if (event.defaultPrevented || !event.ctrlKey || event.altKey || event.shiftKey || event.metaKey) return;
        const key = event.key.toLowerCase();
        if (key !== 'k' && key !== 'p') return;
        const selection = window.getSelection();
        if (key === 'k' && selection && !selection.isCollapsed) return;
        event.preventDefault();
        askPalette(document.activeElement instanceof HTMLElement ? document.activeElement : null);
      }
      document.addEventListener('keydown', keys);
      return () => document.removeEventListener('keydown', keys);
    }, [active]);
    const { store, version } = usePages();
    useEffect(() => {
      function undoKey(event: KeyboardEvent) {
        if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.key.toLowerCase() !== 'z') return;
        if (event.target instanceof HTMLElement && event.target.closest('input, textarea, select, [contenteditable]')) return;
        const screen = route.path[0] ?? null;
        if (!hasRowDeletion(store, screen)) return;
        event.preventDefault();
        event.stopPropagation();
        void undoRowDeletion(store, screen, options.notify);
      }
      // 本文に埋め込んだ表の行を消した後の Ctrl+Z を、ページ本文の取り消し（.wp-blocks の onKeyDown）より先に受け取る
      document.addEventListener('keydown', undoKey, true);
      return () => document.removeEventListener('keydown', undoKey, true);
    }, [store]);
    // Only while on the screen the row was deleted from
    useEffect(() => forgetRowDeletion(store, path[0] ?? null), [store, path[0]]);
    useFollow(path);
    const shown = useOpenPath(version, path, navigate);
    // Only an expansion from the current screen keeps that screen mounted. A later history visit opens the row directly.
    const [panel, setPanel] = useState<{ version: number; from: readonly string[]; row: string; side?: boolean }>();
    const currentPanel = panel?.version === version && shown.length === 1 &&
      shown[0] === (panel.side ? panel.from[0] : panel.row) ? panel : undefined;
    useEffect(() => { if (!currentPanel) setPanel(undefined); }, [shown[0], shown[1], version]);
    const origin = currentPanel?.from ?? shown;
    const [id, block] = origin;
    const capabilities = usePagesCapabilities(store.client);
    const structure = structureAllowed(capabilities);
    const onDelete = client.readOnly ? undefined : remove(store, navigate, structure);
    // A row's page carries no heading menu of its own, but a database inside it still deletes its rows.
    const renderRowPage: RowPage = ({ pageId }) => <Document key={pageId} id={pageId}
      store={store} options={options} navigate={navigate} renderRowPage={renderRowPage} onDelete={onDelete} sharing={capabilities.sharing} row />;
    const search = palette && <SearchPalette store={store} opener={paletteOpener} onClose={() => setPalette(false)}
      open={next => { navigate(next); closeList(); }} />;
    if (id) return <><RowRoute.Provider value={{
      expanded: currentPanel?.side ? undefined : currentPanel?.row,
      side: currentPanel?.side ? currentPanel.row : undefined,
      open(row, direct) {
        setPanel(direct ? undefined : { version, from: origin, row });
        navigate([row]);
      },
      toSide(database, row) {
        setPanel({ version, from: [database], row, side: true });
        navigate([database]);
      },
      back() { setPanel(undefined); navigate([...origin]); },
    }}><Document key={version + ':' + id} id={id} store={store} options={options}
      navigate={navigate} renderRowPage={renderRowPage} routeBlock={block} active={active} listOpener={listOpener}
      sharing={capabilities.sharing} onDelete={onDelete} /></RowRoute.Provider>{search}</>;
    return <>{listOpener && <header className="wp-top">{listOpener}<strong>{options.translate?.('app.frame.pages') ?? t('workspacePages.pages.title')}</strong></header>}

      {options.storage && <StorageBanner client={options.storage.client} openStorage={options.storage.open} />}
      <div className="wp-empty">
        {store.client.readOnly || !structure ? <p>{t('app.frame.selectPage')}</p> : <Button type="button" onClick={() => navigate([store.create(null).id])}>
          <Icon name="plus" />{t('workspacePages.pages.create')}
        </Button>}
      </div>{search}</>;
  }
  return {
    id: 'pages',
    get label() { return options.translate?.('app.frame.pages') ?? t('workspacePages.pages.title'); },
    icon: <SolidRailIcon name="pages" />, List, Body, providesHeader: true,
  };
}

export { createWorkspaceClient, type WorkspaceClient } from './workspace-client';
export type { DatabaseBlockProps, DatabasePageProps, DatabaseLinkPickerProps, DatabaseTarget, RowPage } from './editor/PageEditor';
