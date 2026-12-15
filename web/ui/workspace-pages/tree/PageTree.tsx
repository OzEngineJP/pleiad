import { fmt, t } from '../../../i18n.mjs';
import { ConfirmDialog } from '../../patterns/ConfirmDialog';
import { Button, Input } from '../../components/Controls';
import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type DragEvent, type KeyboardEvent } from 'react';
import { useStore } from 'zustand';
import { Icon } from '../Icon';
import { structureAllowed, usePagesCapabilities } from '../database/capabilities';
import { moveTarget, pageName, type Page, type Place, type SearchResult } from '../model';
import { retryable, type PagesStore } from '../pages-store';
import { withPlace } from '../workspace-client';
import { PageMenu, below, type PageMenuState } from './PageMenu';
import { MoveDialog, moveTargetOf } from '../MoveDialog';
import { PlusGuideDialog, placeIcon, placeName, usePlaceChoice, type PlusEntrance } from './PlaceDialogs';
import type { WorkspaceSwitcher, WorkspaceSwitcherState } from '../workspaces';
import { isPersonalKind } from '../../../workspace-key.mjs';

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

const idle: WorkspaceSwitcherState = { status: 'unavailable', items: [], failed: false };
const noSubscribe = () => () => {};
const noState = () => idle;

/** Plus に届かないとき、Plus のものを黙って消さずに出す 1 行（もう一度試す手つき） */
function PlusUnavailable({ retry }: { retry?: () => void }) {
  return <p className="wp-place-note" role="status">{t('workspacePages.places.unavailable')}
    {retry && <> <Button type="button" className="wp-place-link" onClick={retry}>{t('workspacePages.actions.retry')}</Button></>}</p>;
}

/**
 * 個人のワークスペースの一覧の「共有されたワークスペース」: 招かれた先のワークスペースを 1 行ずつ。押すとそのワークスペースに切り替わる。
 * Plus に届かないときは、一覧を出せないことを 1 行で伝える
 */
function SharedPages({ switcher, unavailable = false }: { switcher: WorkspaceSwitcher; unavailable?: boolean }) {
  const state = useSyncExternalStore(switcher.subscribe, switcher.getState);
  const shared = state.items.filter(item => item.group === 'shared');
  if (unavailable) return <section className="wp-place" aria-label={t('workspacePages.places.shared')}>
    <div className="wp-place-head"><h3>{t('workspacePages.places.shared')}</h3></div>
    <PlusUnavailable />
  </section>;
  if (!shared.length) return null;
  return <section className="wp-place" aria-label={t('workspacePages.places.shared')}>
    <div className="wp-place-head"><h3>{t('workspacePages.places.shared')}</h3></div>
    <ul>{shared.map(item => <li key={item.id}>
      <div className="wp-tree-row" style={{ '--wp-depth': 0 } as CSSProperties}>
        <span className="wp-tree-leaf"><Icon name="page" /></span>
        <Button type="button" className="wp-tree-open" onClick={() => { void switcher.select(item.id); }}>{item.name}</Button>
      </div>
    </li>)}</ul>
  </section>;
}

export function PageTree({ store, path, open, onDelete, personalCleanup = false, onShare, entrance }: {
  personalCleanup?: boolean;
  store: PagesStore; path: readonly string[]; open: (path: string[]) => void; onDelete?: (id: string) => void; onShare?: (page: Page) => void;
  entrance?: PlusEntrance;
}) {
  const states = useStore(store, state => state.placeStates);
  // 保存先が 2 つ（この PC と Plus）あるときは節に分ける。チームのワークスペースと、Plus のない画面は 1 つの一覧のまま
  const sections = Boolean(states?.pc && states.plus !== 'none');
  const plusReady = !states || states.plus === 'ready';
  const plusClient = store.client.places ? withPlace(store.client, 'plus') : store.client;
  // 作る・消す・動かすの入口は、読むだけの所と、中を編集するだけの所（共有されたページのゲスト）では出さない。この PC のページは常に書ける
  const plusStructure = structureAllowed(usePagesCapabilities(plusClient, plusReady));
  // 削除予定の組織（Plus）は読めるが書けない。この PC のページは、その間も書ける
  const switched = useSyncExternalStore(store.client.workspaces?.subscribe ?? noSubscribe, store.client.workspaces?.getState ?? noState);
  const currentWorkspace = switched.items.find(item => item.id === switched.current);
  const scheduled = Boolean(currentWorkspace?.deleteAt);
  const expiredPersonal = Boolean(isPersonalKind(currentWorkspace?.kind) && currentWorkspace?.deleteAt);
  const expiredAt = expiredPersonal ? Date.parse(currentWorkspace?.deleteAt ?? '') : Number.NaN;
  const withoutContract = expiredPersonal && Number.isFinite(expiredAt) && expiredAt <= Date.now();
  const structureOf = (place?: Place) => place === 'pc' || (plusStructure && !scheduled);
  const readOnly = Boolean(store.client.readOnly);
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
  const [guide, setGuide] = useState(false);
  const drag = useRef('');
  const nodes = useRef(new Map<string, HTMLLIElement>());
  const [createMenu, setCreateMenu] = useState(false);
  const newPageButton = useRef<HTMLButtonElement>(null);
  const choice = usePlaceChoice(store);
  const [pendingDelete, setPendingDelete] = useState<Page>();
  const canDelete = (page: Page) => onDelete && structureOf(page.place) &&
    (!readOnly || (personalCleanup && page.place !== 'pc'));
  const canShare = (page: Page) => Boolean(onShare && !readOnly && !scheduled && page.place !== 'pc' && (page.access ?? 0) >= 1);
  const [menu, setMenu] = useState<(PageMenuState & { id: string; page: Page }) | null>(null);
  const [moving, setMoving] = useState<{ pages: Page[]; to: Place } | null>(null);
  const menuPage = menu?.page;
  const moveToOf = (page?: Page) => {
    const to = moveTargetOf(page, sections, plusReady);
    if (!to || !page) return undefined;
    // Plus へは書けるときだけ。契約切れの読み取りからこの PC へ戻す移動は、読み取りのままでも出す
    if ((readOnly && !expiredPersonal) || withoutContract) return undefined;
    if (to === 'plus' && !structureOf('plus')) return undefined;
    return to;
  };
  const canCreate = !readOnly && (sections ? Boolean(states?.pc) || (plusReady && structureOf('plus')) : structureOf('plus'));
  // 検索は、読める保存先のそれぞれに聞いて 1 つの結果にまとめる
  const searched = sections ? [states?.pc && 'pc', states?.plus === 'ready' && 'plus'].filter(Boolean) as Place[] : [undefined];
  const searchKey = searched.join();

  useEffect(() => { void store.loadTree(); }, [store]);
  useEffect(() => {
    if (!query.trim()) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void Promise.allSettled(searched.map(place => store.client.request<SearchResult[]>('search', { text: query, ...(place && { place }) },
        { signal: controller.signal }))).then(answers => {
        if (controller.signal.aborted) return;
        const hits = answers.flatMap(answer => answer.status === 'fulfilled' ? answer.value : []);
        if (hits.length || answers.some(answer => answer.status === 'fulfilled')) setResults(hits);
        else setSearchError(true);
      });
    }, 150);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [query, store, searchKey]);

  const byParent = new Map<string | null, Page[]>();
  for (const page of pages) {
    if (page.inline || page.kind === 'row') continue;
    const children = byParent.get(page.parentId) ?? [];
    children.push(page);
    byParent.set(page.parentId, children);
  }
  for (const children of byParent.values()) children.sort((a, b) => a.position - b.position);
  const placeOfPage = (id: string) => pages.find(page => page.id === id)?.place;
  /** 一覧の頭に並ぶページ。節に分けるときは、その保存先のものだけ */
  const rootsOf = (place?: Place) => (byParent.get(null) ?? []).filter(page => !place || page.place === place);
  const current = path[0];
  const ancestors = new Set<string>();
  for (let parent = pages.find(page => page.id === current)?.parentId; parent;) {
    ancestors.add(parent);
    parent = pages.find(page => page.id === parent)?.parentId;
  }
  const isOpen = (id: string) => expanded[id] ?? (id === current || ancestors.has(id));
  const reveal = (id: string, value: boolean) => setExpanded(previous => ({ ...previous, [id]: value }));
  const visible: string[] = [];
  function visit(page: Page) {
    visible.push(page.id);
    if (isOpen(page.id)) for (const child of byParent.get(page.id) ?? []) visit(child);
  }
  const listed: (Place | undefined)[] = sections ? ['pc', ...(plusReady ? ['plus' as const] : [])] : [undefined];
  for (const place of listed) rootsOf(place).forEach(visit);
  const tabStop = visible.includes(focus) ? focus : visible.includes(current) ? current : visible[0];
  function focusRow(id?: string | null) {
    if (id) nodes.current.get(id)?.focus();
  }
  function add(parentId: string | null, database = false, place?: Place) {
    setCreateMenu(false);
    if (parentId) {
      const created = store.create(parentId, database);
      reveal(parentId, true);
      open([created.id]);
    } else if (place) open([store.create(null, database, false, undefined, place).id]);
    else choice.create(database, created => open([created.id]));
  }
  function move(source: string, target: string, relation: Drop['relation']) {
    // 別の保存先へは、ここでは動かさない（この PC と Plus の間の移動は、移す操作で行う）
    if (placeOfPage(source) !== placeOfPage(target) || !moveTarget(pages, source, target, relation)) return;
    if (relation === 'inside') reveal(target, true);
    void store.movePage(source, target, relation).then(() => focusRow(source));
  }
  function keys(event: KeyboardEvent<HTMLLIElement>, page: Page, children: Page[]) {
    if (event.target !== event.currentTarget) return;
    const index = visible.indexOf(page.id);
    if (event.altKey && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) {
      if (readOnly || !structureOf(page.place)) return;
      event.preventDefault();
      const siblings = (page.parentId ? byParent.get(page.parentId) : rootsOf(page.place)) ?? [];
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
    if (!drag.current || placeOfPage(drag.current) !== placeOfPage(id) || !moveTarget(pages, drag.current, id, relation)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    setDrop({ id, relation });
  }

  const title = (page: Page) => pageName({ ...page, title: drafts[page.id] ?? page.title });
  function renderNodes(items: Page[], depth = 0) {
    return items.map(page => {
      const children = byParent.get(page.id) ?? [];
      const label = title(page);
      const glyph = <Icon name={page.kind === 'database' ? 'table' : 'page'} />;
      const locked = readOnly || !structureOf(page.place);
      return <li key={page.id} role="treeitem" aria-label={label} aria-selected={current === page.id}
        aria-expanded={children.length ? isOpen(page.id) : undefined} tabIndex={page.id === tabStop ? 0 : -1}
        ref={node => { if (node) nodes.current.set(page.id, node); else nodes.current.delete(page.id); }}
        onFocus={event => { if (event.target === event.currentTarget) setFocus(page.id); }}
        onKeyDown={event => keys(event, page, children)}
        onContextMenu={event => {
          if (!canDelete(page) && !canShare(page) && !moveToOf(page)) return;
          event.preventDefault();
          event.stopPropagation();
          setMenu({ id: page.id, page, anchor: { x: event.clientX, y: event.clientY }, opener: nodes.current.get(page.id) ?? null });
        }}>
        <div className="wp-tree-row" data-current={current === page.id || undefined}
          data-drop={drop && drop.id === page.id ? drop.relation : undefined}
          style={{ '--wp-depth': depth } as CSSProperties} draggable={!locked}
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
          {(canDelete(page) || canShare(page) || moveToOf(page)) && <Button type="button" className="wp-tree-more" aria-haspopup="menu" aria-expanded={menu?.id === page.id}
            aria-label={t('workspacePages.pages.pageMore', { page: label })}
            onClick={event => setMenu({ id: page.id, page, anchor: below(event.currentTarget), opener: event.currentTarget })}><Icon name="more" /></Button>}
          {!locked && <Button type="button" className="wp-tree-add" aria-label={t('workspacePages.pages.addChild', { page: label })} onClick={() => add(page.id, false)}><Icon name="plus" /></Button>}
        </div>
        {children.length > 0 && isOpen(page.id) && <ul role="group">{renderNodes(children, depth + 1)}</ul>}
      </li>;
    });
  }
  const tree = (place: Place | undefined, label: string) =>
    <ul role="tree" aria-label={label} aria-busy={!ready}>{renderNodes(rootsOf(place))}</ul>;

  return <section className="wp-list" aria-label={t('workspacePages.pages.list')}>
    {store.client.workspaces && <ScheduledNote switcher={store.client.workspaces} />}
    <label className="wp-search"><Icon name="search" /><Input type="search" placeholder={t('workspacePages.pages.search')} aria-label={t('workspacePages.pages.search')}
      value={query} onChange={event => { setQuery(event.target.value); setResults(null); setSearchError(false); }} /></label>
    {canCreate && <div className="wp-new-row">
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
    </div> : sections ? <>
      {(plusReady || states?.plus === 'unavailable') && store.client.workspaces &&
        <SharedPages switcher={store.client.workspaces} unavailable={states?.plus === 'unavailable'} />}
      <section className="wp-place" aria-label={placeName('pc')}>
        <div className="wp-place-head">
          <h3>{placeIcon('pc')}{placeName('pc')}</h3>
          {!readOnly && <Button type="button" className="wp-icon-button" aria-label={t('workspacePages.places.addTo', { place: placeName('pc') })}
            onClick={() => add(null, false, 'pc')}><Icon name="plus" /></Button>}
        </div>
        {tree('pc', placeName('pc'))}
      </section>
      {states?.plus === 'ready' ? <section className="wp-place" aria-label={placeName('plus')}>
        <div className="wp-place-head">
          <h3>{placeIcon('plus')}{placeName('plus')}</h3>
          {expiredPersonal ? <Button type="button" className="wp-place-link" onClick={() => {
            const roots = rootsOf('plus').filter(page => !page.parentId);
            if (roots.length) setMoving({ pages: roots, to: 'pc' });
          }}>{t('workspacePages.move.moveAllToPc')}</Button> : !readOnly && structureOf('plus') && <Button type="button" className="wp-icon-button" aria-label={t('workspacePages.places.addTo', { place: placeName('plus') })}
            onClick={() => add(null, false, 'plus')}><Icon name="plus" /></Button>}
        </div>
        {expiredPersonal && <p className="wp-place-state">{withoutContract ? t('workspacePages.move.noContract') : t('workspacePages.move.readOnly')}</p>}
        {tree('plus', placeName('plus'))}
      </section> : states?.plus === 'loggedOut' || states?.plus === 'free' ? <section className="wp-place" aria-label={placeName('plus')}>
        <div className="wp-place-head"><h3>{placeIcon('plus')}{placeName('plus')}</h3></div>
        <Button type="button" className="wp-place-link" onClick={() => setGuide(true)}>{t('workspacePages.places.guideLink')}</Button>
      </section> : states?.plus === 'unavailable' ? <section className="wp-place" aria-label={placeName('plus')}>
        <div className="wp-place-head"><h3>{placeIcon('plus')}{placeName('plus')}</h3></div>
        <PlusUnavailable retry={() => store.retry('tree')} />
      </section> : null}
    </> : <>
      <h3>{t('workspacePages.pages.workspace')}</h3>
      {tree(undefined, t('workspacePages.pages.workspacePages'))}
    </>}
    {menu && <PageMenu state={menu} onClose={() => setMenu(null)}
      onShare={menuPage && canShare(menuPage) ? () => onShare?.(menuPage) : undefined}
      onMove={menuPage && moveToOf(menuPage) ? () => { setMoving({ pages: [menuPage], to: moveToOf(menuPage)! }); setMenu(null); } : undefined}
      moveLabel={menuPage && moveToOf(menuPage) ? t(moveToOf(menuPage) === 'pc' ? 'workspacePages.move.toPc' : 'workspacePages.move.toPlus') : undefined}
      onDelete={menuPage && canDelete(menuPage) ? () => {
        if (readOnly) setPendingDelete(menuPage);
        else onDelete?.(menuPage.id);
      } : undefined} />}
    {pendingDelete && readOnly && canDelete(pendingDelete) && <ConfirmDialog
      title={t('workspacePages.pages.confirmPermanentDelete')} danger
      confirmLabel={t('workspacePages.actions.delete')} onClose={() => setPendingDelete(undefined)}
      onConfirm={() => {
        setPendingDelete(undefined);
        onDelete?.(pendingDelete.id);
      }} />}
    {moving && <MoveDialog store={store} pages={moving.pages} to={moving.to} openPlan={entrance?.billing}
      onClose={() => setMoving(null)} onOpen={id => open([id])} />}
    {choice.dialog}
    {guide && <PlusGuideDialog entrance={entrance} signedOut={states?.plus === 'loggedOut'} onClose={() => setGuide(false)} />}
  </section>;
}
