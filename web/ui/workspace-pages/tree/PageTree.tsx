import { fmt, t } from '../../../i18n.mjs';
import { ConfirmDialog } from '../../patterns/ConfirmDialog';
import { DelayedWait } from '../../components/DelayedWait';
import { Button, Input } from '../../components/Controls';
import { Popover } from '../../components/Popover';
import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type DragEvent, type KeyboardEvent } from 'react';
import { useStore } from 'zustand';
import { Icon } from '../Icon';
import { structureAllowed, usePagesCapabilities } from '../database/capabilities';
import { moveTarget, pageName, type Page, type TrashEntry } from '../model';
import { copyPageLink } from '../page-link';
import { purgeConfirmation, purgeFailureText, type Notice } from '../delete-page';
import { retryable, type PagesStore } from '../pages-store';
import { PageMenu, below, type PageMenuState } from './PageMenu';
import { readableUntil, type WorkspaceSwitcher, type WorkspaceSwitcherState } from '../workspaces';
import { isPersonalKind } from '../../../workspace-key.mjs';

type Drop = { id: string; relation: 'before' | 'inside' | 'after' };

/**
 * 削除予定の組織は読めるが書けない。開いたままの画面でその理由が分かるよう、一覧の上に日付つきで一行出す
 * （「この組織は 2026年12月29日 に削除される予定のため、読み取り専用です」。日付が読めないときは日付なしの文）。
 * 契約が終わった後の個人は消えないので、読める期限だけを出す。
 * ワークスペースを選ぶのは左のアイコンの列のボタン（frame/WorkspaceRail.tsx）
 */
function ScheduledNote({ switcher }: { switcher: WorkspaceSwitcher }) {
  const state = useSyncExternalStore(switcher.subscribe, switcher.getState);
  const current = state.items.find(item => item.id === state.current);
  const deleteAt = current?.deleteAt;
  if (!deleteAt) return null;
  if (isPersonalKind(current.kind)) return <p className="wp-ws-note">{readableUntil(deleteAt)}</p>;
  const date = fmt.dateTime(deleteAt, { year: 'numeric', month: 'long', day: 'numeric' });
  return <p className="wp-ws-note">{date ? t('workspacePages.pages.scheduledNote', { date }) : t('workspacePages.pages.readOnly')}</p>;
}

const idle: WorkspaceSwitcherState = { status: 'unavailable', items: [], failed: false };
const noSubscribe = () => () => {};
const noState = () => idle;

/**
 * 個人のワークスペースの一覧の「共有されたワークスペース」: 招かれた先のワークスペースを 1 行ずつ。押すとそのワークスペースに切り替わる。
 * Plus に届かないときは、一覧を出せないことを 1 行で伝える
 */
function SharedPages({ switcher }: { switcher: WorkspaceSwitcher }) {
  const state = useSyncExternalStore(switcher.subscribe, switcher.getState);
  const shared = state.items.filter(item => item.group === 'shared');
  const unreachable = state.fallback === 'unreachable';
  if (!shared.length && !unreachable) return null;
  return <section className="wp-place" aria-label={t('workspacePages.places.shared')}>
    <div className="wp-place-head"><h3>{t('workspacePages.places.shared')}</h3></div>
    {unreachable ? <p className="wp-place-note" role="status">{t('workspacePages.places.unavailable')}</p> : <ul>{shared.map(item => <li key={item.id}>
      <div className="wp-tree-row" style={{ '--wp-depth': 0 } as CSSProperties}>
        <span className="wp-tree-leaf"><Icon name="page" /></span>
        <Button type="button" className="wp-tree-open" onClick={() => { void switcher.select(item.id); }}>{item.name}</Button>
      </div>
    </li>)}</ul>}
  </section>;
}

export function PageTree({ store, path, open, onDelete, personalCleanup = false, onShare, onOpenSearch, notify }: {
  personalCleanup?: boolean;
  store: PagesStore; path: readonly string[]; open: (path: string[]) => void; onDelete?: (id: string) => void; onShare?: (page: Page) => void;
  onOpenSearch?: () => void; notify?: Notice;
}) {
  const onPlus = useStore(store, state => (state.keptOn ?? 'plus') === 'plus');
  // 作る・消す・動かすの入口は、読むだけの所と、中を編集するだけの所（共有されたページのゲスト）では出さない
  const structure = structureAllowed(usePagesCapabilities(store.client));
  const switched = useSyncExternalStore(store.client.workspaces?.subscribe ?? noSubscribe, store.client.workspaces?.getState ?? noState);
  const currentWorkspace = switched.items.find(item => item.id === switched.current);
  // 削除予定の組織・契約の切れた Plus は、読めるが書けない（この PC などに置いたページは、その間も書ける）
  const scheduled = onPlus && Boolean(currentWorkspace?.deleteAt);
  const personal = Boolean(store.client.pageHost) || currentWorkspace?.group === 'personal';
  const readOnly = Boolean(store.client.readOnly);
  const frozen = store.client.pageHost?.offline || store.client.pageHost?.blocked;
  const locked = readOnly || scheduled || !structure;
  const pages = useStore(store, state => state.pages);
  const drafts = useStore(store, state => state.titles);
  const ready = useStore(store, state => state.treeReady);
  const error = useStore(store, state => state.treeError ?? state.errors.tree);
  const canRetry = useStore(store, state => state.treeError !== undefined || retryable(state, 'tree'));
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [focus, setFocus] = useState('');
  const [renaming, setRenaming] = useState<{ id: string; draft: string } | null>(null);
  const [trashOpen, setTrashOpen] = useState(false);
  const [trash, setTrash] = useState<TrashEntry[] | null>(null);
  const [trashFailed, setTrashFailed] = useState(false);
  const [purging, setPurging] = useState<TrashEntry | null>(null);
  const trashRow = useRef<HTMLButtonElement>(null);
  const [drop, setDrop] = useState<Drop>();
  const drag = useRef('');
  const nodes = useRef(new Map<string, HTMLLIElement>());
  const [createMenu, setCreateMenu] = useState(false);
  const newPageButton = useRef<HTMLButtonElement>(null);
  const [pendingDelete, setPendingDelete] = useState<Page>();
  // 読むだけの画面でも、契約の猶予の間の整理（Plus のページを消す）はできる
  const canDelete = () => onDelete && structure && !scheduled && (!readOnly || (personalCleanup && onPlus));
  const canShare = (page: Page) => Boolean(onShare && !readOnly && !scheduled && onPlus && (page.access ?? 0) >= 1);
  const [menu, setMenu] = useState<(PageMenuState & { id: string; page: Page }) | null>(null);
  const menuPage = menu?.page;

  useEffect(() => { void store.loadTree(); }, [store]);

  const byParent = new Map<string | null, Page[]>();
  for (const page of pages) {
    if (page.inline || page.kind === 'row') continue;
    const children = byParent.get(page.parentId) ?? [];
    children.push(page);
    byParent.set(page.parentId, children);
  }
  for (const children of byParent.values()) children.sort((a, b) => a.position - b.position);
  const roots = byParent.get(null) ?? [];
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
  roots.forEach(visit);
  const tabStop = visible.includes(focus) ? focus : visible.includes(current) ? current : visible[0];
  function focusRow(id?: string | null) {
    if (id) nodes.current.get(id)?.focus();
  }
  function add(parentId: string | null, database = false) {
    setCreateMenu(false);
    if (parentId) {
      const created = store.create(parentId, database);
      reveal(parentId, true);
      open([created.id]);
    } else open([store.create(null, database).id]);
  }
  function move(source: string, target: string, relation: Drop['relation']) {
    if (locked || !moveTarget(pages, source, target, relation)) return;
    if (relation === 'inside') reveal(target, true);
    void store.movePage(source, target, relation).then(() => focusRow(source));
  }
  function keys(event: KeyboardEvent<HTMLLIElement>, page: Page, children: Page[]) {
    if (event.target !== event.currentTarget) return;
    const index = visible.indexOf(page.id);
    if (event.altKey && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) {
      if (locked) return;
      event.preventDefault();
      const siblings = byParent.get(page.parentId) ?? [];
      const position = siblings.findIndex(sibling => sibling.id === page.id);
      if (event.key === 'ArrowUp' && siblings[position - 1]) move(page.id, siblings[position - 1].id, 'before');
      if (event.key === 'ArrowDown' && siblings[position + 1]) move(page.id, siblings[position + 1].id, 'after');
      if (event.key === 'ArrowRight' && siblings[position - 1]) move(page.id, siblings[position - 1].id, 'inside');
      if (event.key === 'ArrowLeft' && page.parentId) move(page.id, page.parentId, 'after');
      return;
    }
    if (event.key === 'F2' && !locked) {
      event.preventDefault();
      event.stopPropagation();
      startRename(page);
      return;
    }
    // Ctrl+L on a row copies that row's link (the menu's item shows the same key)
    if (event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey && event.key.toLowerCase() === 'l') {
      event.preventDefault();
      event.stopPropagation();
      copyLink(page);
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
  function startRename(page: Page) {
    setMenu(null);
    setRenaming({ id: page.id, draft: title(page) });
  }
  function commitRename() {
    if (!renaming) return;
    void store.rename(renaming.id, renaming.draft.trim());
    setRenaming(null);
  }
  async function copyLink(page: Page) {
    const copied = await copyPageLink(page.id, onPlus ? switched.current : undefined, store.client.pageHost?.id);
    notify?.(copied ? t('chat.message.linkCopied') : t('timeline.code.copyFailed'));
    return copied;
  }
  function loadTrash() {
    setTrashFailed(false);
    void store.listTrash().then(setTrash, () => { setTrash([]); setTrashFailed(true); });
  }
  function restoreTrash(entry: TrashEntry) {
    void store.restorePage({ id: entry.pageId, title: entry.title, kind: entry.kind, parentId: entry.parentId, next: null,
      deletionId: entry.deletionId, pageIds: entry.pageIds })
      .then(() => setTrash(current => current?.filter(item => item.deletionId !== entry.deletionId) ?? null))
      .catch(() => notify?.(t('workspacePages.pages.restoreFailed')));
  }
  function purgeTrash(entry: TrashEntry) {
    setPurging(null);
    void store.purgeTrash(entry).then(() => setTrash(current => current?.filter(item => item.deletionId !== entry.deletionId) ?? null))
      .catch(error => notify?.(purgeFailureText(error)));
  }
  function trashPath(entry: TrashEntry) {
    const parent = entry.parentId ? pages.find(page => page.id === entry.parentId) : undefined;
    const path = parent ? pageName(parent) : personal ? '' : t('workspacePages.pages.workspace');
    const children = entry.pageIds.length - 1;
    const detail = [path, children > 0 && t('workspacePages.trash.withChildren', { count: children })].filter(Boolean).join(' · ');
    return detail ? <small>{detail}</small> : null;
  }
  function renderNodes(items: Page[], depth = 0) {
    return items.map(page => {
      const children = byParent.get(page.id) ?? [];
      const label = title(page);
      const glyph = <Icon name={page.kind === 'database' ? 'table' : 'page'} />;
      return <li key={page.id} role="treeitem" aria-label={label} aria-selected={current === page.id}
        aria-expanded={children.length ? isOpen(page.id) : undefined} tabIndex={page.id === tabStop ? 0 : -1}
        ref={node => { if (node) nodes.current.set(page.id, node); else nodes.current.delete(page.id); }}
        onFocus={event => { if (event.target === event.currentTarget) setFocus(page.id); }}
        onKeyDown={event => keys(event, page, children)}
        onContextMenu={event => {
          if (!canDelete() && !canShare(page)) return;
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
          {!frozen && renaming?.id === page.id ? <Input className="wp-tree-rename" aria-label={t('workspacePages.actions.rename')} value={renaming.draft} autoFocus
            onChange={event => { store.draftTitle(page.id, event.target.value); setRenaming({ id: page.id, draft: event.target.value }); }} onBlur={commitRename}
            onKeyDown={event => {
              if (event.key === 'Enter') { event.preventDefault(); commitRename(); }
              if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); store.draftTitle(page.id, null); setRenaming(null); }
            }} />
            : <Button type="button" tabIndex={-1} className="wp-tree-open" onClick={() => open([page.id])}>{label}</Button>}
          {renaming?.id !== page.id && (canDelete() || canShare(page)) && <Button type="button" className="wp-tree-more" aria-haspopup="menu" aria-expanded={menu?.id === page.id}
            aria-label={t('workspacePages.pages.pageMore', { page: label })}
            onClick={event => setMenu({ id: page.id, page, anchor: below(event.currentTarget), opener: event.currentTarget })}><Icon name="more" /></Button>}
          {renaming?.id !== page.id && !locked && <Button type="button" className="wp-tree-add" aria-label={t('workspacePages.pages.addChild', { page: label })} onClick={() => add(page.id, false)}><Icon name="plus" /></Button>}
        </div>
        {children.length > 0 && isOpen(page.id) && <ul role="group">{renderNodes(children, depth + 1)}</ul>}
      </li>;
    });
  }
  return <section className="wp-list" aria-label={t('workspacePages.pages.list')}>
    {store.client.workspaces && onPlus && <ScheduledNote switcher={store.client.workspaces} />}
    <Button type="button" disabled={frozen} className="wp-search wp-search-entry" onClick={() => onOpenSearch?.()}><Icon name="search" />
      <span>{t('workspacePages.pages.search')}</span><kbd>Ctrl K</kbd></Button>
    {(!locked || frozen) && <div className="wp-new-row">
      <Button type="button" disabled={frozen} onClick={() => add(null)}><Icon name="plus" />{t('workspacePages.pages.create')}</Button>
      <Button ref={newPageButton} disabled={frozen} type="button" className="wp-icon-button" aria-label={t('workspacePages.pages.chooseNewType')}
        aria-expanded={createMenu} onClick={() => setCreateMenu(!createMenu)}><Icon name="down" /></Button>
      {createMenu && !frozen && <div className="wp-floating wp-new-menu" onKeyDown={event => {
        if (event.key === 'Escape') { setCreateMenu(false); newPageButton.current?.focus(); }
      }}>
        <Button autoFocus type="button" onClick={() => add(null, true)}><Icon name="table" />{t('workspacePages.database.create')}</Button>
      </div>}
    </div>}
    {error && <p role="alert" className="wp-error">{error} {canRetry && !frozen && <Button type="button" onClick={() => store.retry('tree')}>{t('workspacePages.actions.retry')}</Button>}</p>}
    {/* 個人のページは 1 つの並び。見出しは、組織などのワークスペースでだけ出す */}
    {!personal && <h3>{t('workspacePages.pages.workspace')}</h3>}
    <ul role="tree" aria-label={t('workspacePages.pages.workspacePages')} aria-busy={!ready}>{renderNodes(roots)}</ul>
    {!ready && !roots.length && <DelayedWait label={t('workspacePages.actions.loading')}><div className="wp-tree-skeleton" aria-hidden="true">
      {[70, 52, 62, 44, 58].map(width => <div className="wp-tree-skel" key={width}>
        <span className="history-line wp-tree-skel-icon" /><span className="history-line" style={{ maxWidth: `${width}%` }} />
      </div>)}
    </div></DelayedWait>}
    {store.client.places && personal && store.client.workspaces && <SharedPages switcher={store.client.workspaces} />}
    <div className="wp-trash">
      <Button ref={trashRow} disabled={frozen} type="button" className="wp-tree-row wp-trash-open" aria-haspopup="dialog" aria-expanded={trashOpen} onClick={() => {
        const next = !trashOpen;
        setTrashOpen(next);
        setPurging(null);
        if (next) loadTrash();
      }}><span className="wp-tree-leaf"><Icon name="trash" /></span><span className="wp-tree-open-label">{t('workspacePages.trash.title')}</span></Button>
      {trashOpen && !frozen && trashRow.current && <Popover role="dialog" className="pop wp-trash-pop" label={t('workspacePages.trash.title')}
        anchor={{ x: 0, y: 0, beside: trashRow.current }} opener={trashRow.current} onClose={() => { setTrashOpen(false); setPurging(null); }}>
        <div className="head">{t('workspacePages.trash.title')}</div>
        {trash === null ? <p className="wp-trash-note">{t('workspacePages.actions.loading')}</p> : <>
          {trash.map(entry => purging?.deletionId === entry.deletionId
            ? <div className="wp-confirm" key={entry.deletionId} role="group" aria-label={t('workspacePages.trash.purgeNamed', { page: pageName(entry) })}>
              <p>{purgeConfirmation(entry)}</p>
              <div>
                <Button type="button" autoFocus onClick={() => setPurging(null)}>{t('workspacePages.trash.cancelPurge')}</Button>
                <Button type="button" className="danger" onClick={() => purgeTrash(entry)}>{t('workspacePages.actions.deletePermanently')}</Button>
              </div>
            </div>
            : <div className="wp-trash-item" key={entry.deletionId}>
              <span className="what"><Icon name={entry.kind === 'database' ? 'table' : 'page'} />
                <span><b>{pageName(entry)}</b>{trashPath(entry)}</span></span>
              <Button type="button" className="wp-icon-button" aria-label={t('workspacePages.trash.restoreNamed', { page: pageName(entry) })}
                title={t('workspacePages.pages.restore')} onClick={() => restoreTrash(entry)}><Icon name="restore" /></Button>
              <Button type="button" className="wp-icon-button" aria-label={t('workspacePages.trash.purgeNamed', { page: pageName(entry) })}
                title={t('workspacePages.actions.deletePermanently')} onClick={() => setPurging(entry)}><Icon name="trash" /></Button>
            </div>)}
          {trashFailed && <p className="wp-trash-note" role="status">{t('workspacePages.trash.loadFailed')}</p>}
          {!trash.length && !trashFailed && <p className="wp-trash-note wp-trash-empty" role="status">{t('workspacePages.trash.empty')}</p>}
        </>}
      </Popover>}
    </div>
    {menu && <PageMenu state={menu} onClose={() => setMenu(null)}
      onRename={menuPage && !locked ? () => startRename(menuPage) : undefined}
      onCopyLink={menuPage ? () => copyLink(menuPage) : undefined}
      onShare={menuPage && canShare(menuPage) ? () => onShare?.(menuPage) : undefined}
      onDelete={menuPage && canDelete() ? () => {
        if (readOnly) setPendingDelete(menuPage);
        else onDelete?.(menuPage.id);
      } : undefined} />}
    {pendingDelete && readOnly && canDelete() && <ConfirmDialog
      title={t('workspacePages.pages.confirmPermanentDelete')} danger
      confirmLabel={t('workspacePages.actions.delete')} onClose={() => setPendingDelete(undefined)}
      onConfirm={() => {
        setPendingDelete(undefined);
        onDelete?.(pendingDelete.id);
      }} />}
  </section>;
}
