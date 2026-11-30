import { t } from '../../i18n.mjs';
import { useEffect, useSyncExternalStore, type ComponentType, type ReactNode } from 'react';
import { useStore } from 'zustand';
import { Button } from '../components/Controls';
import { Icon } from './Icon';
import { SolidRailIcon } from '../frame/icons';
import type { FrameSectionProps } from '../frame/types';
import { PageEditor, type EditorOptions, type RowPage } from './editor/PageEditor';
import { createPagesStore, type PagesStore, type SyncState } from './pages-store';
import { PageTree } from './tree/PageTree';
import type { WorkspaceClient } from './workspace-client';
import './pages.css';

// Structural contract shared with AppFrame. The fixture uses the same entry points.
export type PagesSectionProps = FrameSectionProps;
export type PagesAreaOptions = EditorOptions & {
  client: WorkspaceClient;
  subscribeSync?: (pageId: string, onState: (state: SyncState) => void) => (() => void) | void;
};
const noScope = () => undefined;
const noSubscription = () => () => {};

function Document({ id, store, options, navigate, renderRowPage, routeBlock, row, listOpener, active = true }: {
  id: string; store: PagesStore; options: PagesAreaOptions; navigate: (path: string[]) => void;
  renderRowPage: RowPage; routeBlock?: string; row?: boolean; listOpener?: ReactNode; active?: boolean;
}) {
  const doc = useStore(store, state => state.docs[id]);
  const error = useStore(store, state => state.errors[id]);
  const naming = useStore(store, state => state.focusTitle === id);
  useEffect(() => {
    if (!active) return;
    void store.openPage(id);
    return options.subscribeSync?.(id, state => store.setSyncState(id, state));
  }, [active, id, options, store]);
  if (!doc) return <>{listOpener && <header className="wp-top">{listOpener}</header>}{error
    ? <div className="wp-empty" role="alert">{error} <Button type="button" onClick={() => store.retry(id)}>{t('workspacePages.actions.retry')}</Button></div>
    : <div className="wp-empty" role="status">{t('workspacePages.pages.loading')}</div>}</>;
  const Database = options.DatabasePage;
  if (!row && !naming && doc.kind === 'database' && Database) {
    return <Database client={store.client} databaseId={id} viewId={routeBlock}
      onBack={() => navigate(doc.parentId ? [doc.parentId] : [])} renderRowPage={renderRowPage} listOpener={listOpener} />;
  }
  return <PageEditor doc={doc} store={store} options={options} open={navigate} renderRowPage={renderRowPage}
    routeBlock={routeBlock} row={row} listOpener={listOpener} />;
}

export function createPagesArea(options: PagesAreaOptions): {
  id: 'pages'; label: string; icon: React.ReactNode; providesHeader: true;
  List: ComponentType<PagesSectionProps>; Body: ComponentType<PagesSectionProps>;
} {
  const { client } = options;
  const scope = client.scope;
  let current: { snapshot: unknown; store: PagesStore; version: number } | undefined;
  function usePages() {
    const snapshot = useSyncExternalStore(scope?.subscribe ?? noSubscription, scope?.getSnapshot ?? noScope);
    if (!current || !Object.is(snapshot, current.snapshot)) {
      const scoped: WorkspaceClient = {
        scope,
        readOnly: client.readOnly,
        request(operation, input, requestOptions) {
          if (!Object.is(snapshot, scope?.getSnapshot())) {
            return Promise.reject(new DOMException('Workspace scope changed', 'AbortError'));
          }
          return client.request(operation, input, requestOptions);
        },
      };
      current = { snapshot, store: createPagesStore(scoped), version: (current?.version ?? 0) + 1 };
    }
    return current;
  }
  function List({ path, navigate, closeList }: PagesSectionProps) {
    const { store, version } = usePages();
    return <PageTree key={version} store={store} path={path} open={next => { navigate(next); closeList(); }} />;
  }
  function Body({ path, navigate, active, listOpener }: PagesSectionProps) {
    const { store, version } = usePages();
    const [id, block] = path;
    const renderRowPage: RowPage = ({ pageId }) => <Document key={pageId} id={pageId}
      store={store} options={options} navigate={navigate} renderRowPage={renderRowPage} row />;
    if (id) return <Document key={version + ':' + id} id={id} store={store} options={options}
      navigate={navigate} renderRowPage={renderRowPage} routeBlock={block} active={active} listOpener={listOpener} />;
    return <>{listOpener && <header className="wp-top">{listOpener}<strong>{options.translate?.('app.frame.pages') ?? t('workspacePages.pages.title')}</strong></header>}
      <div className="wp-empty">
        {store.client.readOnly ? <p>{t('app.frame.selectPage')}</p> : <Button type="button" onClick={() => { const page = store.create(null); navigate([page.id]); }}>
          <Icon name="plus" />{t('workspacePages.pages.create')}
        </Button>}
      </div></>;
  }
  return {
    id: 'pages',
    get label() { return options.translate?.('app.frame.pages') ?? t('workspacePages.pages.title'); },
    icon: <SolidRailIcon name="pages" />, List, Body, providesHeader: true,
  };
}

export { createWorkspaceClient, type WorkspaceClient } from './workspace-client';
export type { DatabaseBlockProps, DatabasePageProps, DatabaseLinkPickerProps, DatabaseTarget, RowPage } from './editor/PageEditor';
