import { fmt, t } from '../../../i18n.mjs';
import { Button, Input } from '../../components/Controls';
import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type DragEvent, type KeyboardEvent } from 'react';
import { useStore } from 'zustand';
import { Icon } from '../Icon';
import { structureAllowed, usePagesCapabilities } from '../database/capabilities';
import { moveTarget, pageName, type Page, type SearchResult } from '../model';
import { retryable, type PagesStore } from '../pages-store';
import { PageMenu, below, type PageMenuState } from './PageMenu';
import type { WorkspaceSwitcher } from '../workspaces';

type Drop = { id: string; relation: 'before' | 'inside' | 'after' };

/**
 * 削除予定の組織は読めるが書けない。開いたままの画面でその理由が分かるよう、一覧の上に日付つきで一行出す
 * （「この組織は 2026年12月29日 に削除される予定のため、読み取り専用です」。日付が読めないときは日付なしの文）。
 * ワークスペースを選ぶのは左のアイコンの列のボタン（frame/WorkspaceRail.tsx）
 */
function ScheduledNote({ switcher }: { switcher: WorkspaceSwitcher }) {
  const state = useSyncExternalStore(switcher.subscribe, switcher.getState);
  const deleteAt = state.items.find(item => item.id === state.current)?.deleteAt;
  if (!deleteAt) return null;
  const date = fmt.dateTime(deleteAt, { year: 'numeric', month: 'long', day: 'numeric' });
  return <p className="wp-ws-note">{date ? t('workspacePages.pages.scheduledNote', { date }) : t('workspacePages.pages.readOnly')}</p>;
}

export function PageTree({ store, path, open, onDelete, onShare }: {
  store: PagesStore; path: readonly string[]; open: (path: string[]) => void; onDelete?: (id: string) => void; onShare?: (page: Page) => void;
}) {
  // 作る・消す・動かすの入口は、読むだけの所と、中を編集するだけの所（共有されたページのゲスト）では出さない
  const structure = structureAllowed(usePagesCapabilities(store.client));
  const readOnly = store.client.readOnly || !structure;
  const pages = useStore(store, state => state.pages);
  const drafts = useStore(store, state => state.titles);
  const ready = useStore(store, state => state.treeReady);
  const error = useStore(store, state => state.treeError ?? state.errors.tree);
  const canRetry = useStore(store, state => state.treeError !== undefined || retryable(state, 'tree'));
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [focus, setFocus] = useState('');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchResult[] | null>(null);
  const [searchError, setSearchError] = useState(false);
  const [drop, setDrop] = useState<Drop>();
  const drag = useRef('');
  const nodes = useRef(new Map<string, HTMLLIElement>());
  const [createMenu, setCreateMenu] = useState(false);
  const newPageButton = useRef<HTMLButtonElement>(null);
  const canShare = (page: Page) => Boolean(onShare && (page.access ?? 0) >= 4);
  const [menu, setMenu] = useState<(PageMenuState & { id: string; page: Page }) | null>(null);
  const menuPage = menu?.page;

  useEffect(() => { void store.loadTree(); }, [store]);
  useEffect(() => {
    if (!query.trim()) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void store.client.request<SearchResult[]>('search', { text: query }, { signal: controller.signal })
        .then(hits => { if (!controller.signal.aborted) setResults(hits); })
        .catch(() => { if (!controller.signal.aborted) setSearchError(true); });
    }, 150);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [query, store]);

  const byParent = new Map<string | null, Page[]>();
  for (const page of pages) {
    if (page.inline || page.kind === 'row') continue;
    const children = byParent.get(page.parentId) ?? [];
    children.push(page);
    byParent.set(page.parentId, children);
  }
  for (const children of byParent.values()) children.sort((a, b) => a.position - b.position);
  const current = path[0];
  const ancestors = new Set<string>();
  for (let parent = pages.find(page => page.id === current)?.parentId; parent;) {
    ancestors.add(parent);
    parent = pages.find(page => page.id === parent)?.parentId;
  }
  const isOpen = (id: string) => expanded[id] ?? (id === current || ancestors.has(id));
  const reveal = (id: string, value: boolean) => setExpanded(previous => ({ ...previous, [id]: value }));
  const visible: string[] = [];
  function visit(parent: string | null) {
    for (const page of byParent.get(parent) ?? []) {
      visible.push(page.id);
      if (isOpen(page.id)) visit(page.id);
    }
  }
  visit(null);
  const tabStop = visible.includes(focus) ? focus : visible.includes(current) ? current : visible[0];
  function focusRow(id?: string | null) {
    if (id) nodes.current.get(id)?.focus();
  }
  function add(parentId: string | null, database = false) {
    setCreateMenu(false);
    const created = store.create(parentId, database);
    if (parentId) reveal(parentId, true);
    open([created.id]);
  }
  function move(source: string, target: string, relation: Drop['relation']) {
    if (!moveTarget(pages, source, target, relation)) return;
    if (relation === 'inside') reveal(target, true);
    void store.movePage(source, target, relation).then(() => focusRow(source));
  }
  function keys(event: KeyboardEvent<HTMLLIElement>, page: Page, children: Page[]) {
    if (event.target !== event.currentTarget) return;
    const index = visible.indexOf(page.id);
    if (event.altKey && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) {
      if (readOnly) return;
      event.preventDefault();
      const siblings = byParent.get(page.parentId) ?? [];
      const position = siblings.findIndex(sibling => sibling.id === page.id);
      if (event.key === 'ArrowUp' && siblings[position - 1]) move(page.id, siblings[position - 1].id, 'before');
      if (event.key === 'ArrowDown' && siblings[position + 1]) move(page.id, siblings[position + 1].id, 'after');
      if (event.key === 'ArrowRight' && siblings[position - 1]) move(page.id, siblings[position - 1].id, 'inside');
      if (event.key === 'ArrowLeft' && page.parentId) move(page.id, page.parentId, 'after');
      return;
    }
    switch (event.key) {
      case 'ArrowDown': focusRow(visible[index + 1]); break;
      case 'ArrowUp': focusRow(visible[index - 1]); break;
      case 'Home': focusRow(visible[0]); break;
      case 'End': focusRow(visible.at(-1)); break;
      case 'ArrowRight':
        if (isOpen(page.id)) focusRow(children[0]?.id);
        else if (children.length) reveal(page.id, true);
        break;
      case 'ArrowLeft':
        if (isOpen(page.id) && children.length) reveal(page.id, false);
        else focusRow(page.parentId);
        break;
      case 'Enter':
      case ' ': open([page.id]); break;
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
  }

  function dragOver(event: DragEvent<HTMLDivElement>, id: string) {
    const rect = event.currentTarget.getBoundingClientRect();
    const offset = (event.clientY - rect.top) / rect.height;
    const relation = offset < 0.25 ? 'before' : offset > 0.75 ? 'after' : 'inside';
    if (!drag.current || !moveTarget(pages, drag.current, id, relation)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    setDrop({ id, relation });
  }

  const title = (page: Page) => pageName({ ...page, title: drafts[page.id] ?? page.title });
  function renderNodes(parent: string | null, depth = 0) {
    return (byParent.get(parent) ?? []).map(page => {
      const children = byParent.get(page.id) ?? [];
      const label = title(page);
      const glyph = <Icon name={page.kind === 'database' ? 'table' : 'page'} />;
      return <li key={page.id} role="treeitem" aria-label={label} aria-selected={current === page.id}
        aria-expanded={children.length ? isOpen(page.id) : undefined} tabIndex={page.id === tabStop ? 0 : -1}
        ref={node => { if (node) nodes.current.set(page.id, node); else nodes.current.delete(page.id); }}
        onFocus={event => { if (event.target === event.currentTarget) setFocus(page.id); }}
        onKeyDown={event => keys(event, page, children)}
        onContextMenu={event => {
          if (!onDelete && !canShare(page)) return;
          event.preventDefault();
          event.stopPropagation();
          setMenu({ id: page.id, page, anchor: { x: event.clientX, y: event.clientY }, opener: nodes.current.get(page.id) ?? null });
        }}>
        <div className="wp-tree-row" data-current={current === page.id || undefined}
          data-drop={drop && drop.id === page.id ? drop.relation : undefined}
          style={{ '--wp-depth': depth } as CSSProperties} draggable={!readOnly}
          onDragStart={event => { drag.current = page.id; event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', label); }}
          onDragOver={event => dragOver(event, page.id)}
          onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setDrop(undefined); }}
          onDragEnd={() => { drag.current = ''; setDrop(undefined); }}
          onDrop={event => {
            event.preventDefault();
            if (drop && drop.id === page.id) move(drag.current, page.id, drop.relation);
            setDrop(undefined);
          }}>
          {children.length ? <Button type="button" className="wp-tree-toggle" aria-expanded={isOpen(page.id)}
            aria-label={isOpen(page.id)
              ? t('workspacePages.pages.collapseChildren', { page: label })
              : t('workspacePages.pages.expandChildren', { page: label })}
            onClick={() => reveal(page.id, !isOpen(page.id))}>
            <span className="wp-tree-glyph">{glyph}</span><span className="wp-tree-chevron"><Icon name={isOpen(page.id) ? 'down' : 'right'} /></span>
          </Button> : <span className="wp-tree-leaf">{glyph}</span>}
          <Button type="button" tabIndex={-1} className="wp-tree-open" onClick={() => open([page.id])}>{label}</Button>
          {(onDelete || canShare(page)) && !readOnly && <Button type="button" className="wp-tree-more" aria-haspopup="menu" aria-expanded={menu?.id === page.id}
            aria-label={t('workspacePages.pages.pageMore', { page: label })}
            onClick={event => setMenu({ id: page.id, page, anchor: below(event.currentTarget), opener: event.currentTarget })}><Icon name="more" /></Button>}
          {!readOnly && <Button type="button" className="wp-tree-add" aria-label={t('workspacePages.pages.addChild', { page: label })} onClick={() => add(page.id, false)}><Icon name="plus" /></Button>}
        </div>
        {children.length > 0 && isOpen(page.id) && <ul role="group">{renderNodes(page.id, depth + 1)}</ul>}
      </li>;
    });
  }

  return <section className="wp-list" aria-label={t('workspacePages.pages.list')}>
    {store.client.workspaces && <ScheduledNote switcher={store.client.workspaces} />}
    <label className="wp-search"><Icon name="search" /><Input type="search" placeholder={t('workspacePages.pages.search')} aria-label={t('workspacePages.pages.search')}
      value={query} onChange={event => { setQuery(event.target.value); setResults(null); setSearchError(false); }} /></label>
    {!readOnly && <div className="wp-new-row">
      <Button type="button" onClick={() => add(null)}><Icon name="plus" />{t('workspacePages.pages.create')}</Button>
      <Button ref={newPageButton} type="button" className="wp-icon-button" aria-label={t('workspacePages.pages.chooseNewType')}
        aria-expanded={createMenu} onClick={() => setCreateMenu(!createMenu)}><Icon name="down" /></Button>
      {createMenu && <div className="wp-floating wp-new-menu" onKeyDown={event => {
        if (event.key === 'Escape') { setCreateMenu(false); newPageButton.current?.focus(); }
      }}>
        <Button autoFocus type="button" onClick={() => add(null, true)}><Icon name="table" />{t('workspacePages.database.create')}</Button>
      </div>}
    </div>}
    {error && <p role="alert" className="wp-error">{error} {canRetry && <Button type="button" onClick={() => store.retry('tree')}>{t('workspacePages.actions.retry')}</Button>}</p>}
    {query.trim() ? <div className="wp-search-results" aria-live="polite">
      {searchError ? <p>{t('workspacePages.pages.searchFailed')}</p> : results === null ? <p>{t('workspacePages.actions.searching')}</p> : results.length ? results.map((result, index) =>
        <Button type="button" key={`${result.pageId}-${result.blockId}-${index}`}
          onClick={() => open(result.blockId ? [result.pageId, result.blockId] : [result.pageId])}>
          <Icon name="page" /><span>{pageName({ title: result.title, kind: 'page' })}
            {result.source !== 'title' && <small>{result.text}</small>}</span>
        </Button>) : <p>{t('workspacePages.pages.noMatches')}</p>}
    </div> : <>
      <h3>{t('workspacePages.pages.workspace')}</h3>
      <ul role="tree" aria-label={t('workspacePages.pages.workspacePages')} aria-busy={!ready}>{renderNodes(null)}</ul>
    </>}
    {menu && <PageMenu state={menu} onClose={() => setMenu(null)}
      onShare={menuPage && canShare(menuPage) ? () => onShare?.(menuPage) : undefined}
      onDelete={onDelete && (() => onDelete(menu.id))} />}
  </section>;
}
