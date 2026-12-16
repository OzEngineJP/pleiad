import { t } from '../../../i18n.mjs';
import { openExternalLink, openMailLink, textLinkAction } from '../../../link-open.mjs';
import { Button, Input } from '../../components/Controls';
import { Fragment, useContext, useEffect, useId, useRef, useState, useSyncExternalStore, type ComponentType, type DragEvent, type KeyboardEvent, type ReactNode } from 'react';
import { useStore } from 'zustand';
import { Icon } from '../Icon';
import { isComposingKey, isMac } from '../../../keyboard.mjs';
import { type Block, type Comment, type Edit, type PageDocument, type Segment, type Selection,
  hiddenReference, isKnownBlock, newId, pageName, paragraph, segments, staleChildPages } from '../model';
import type { PagePeer } from '../../data/workspace-http';
import { retryable, type PagesStore } from '../pages-store';
import type { WorkspaceClient } from '../workspace-client';
import { CommentPopover, CommentsPanel, type CommentTarget } from '../comments/Comments';
import { PageTitleField } from '../PageTitleField';
import { RightPanePortal, RightPaneProvider } from '../right-pane';
import { RowShareRegisterContext } from '../row-share';
import { BackToChat } from '../BackToChat';
import { PageMenu, below, type PageMenuState } from '../tree/PageMenu';
import { MoveDialog, moveTargetOf } from '../MoveDialog';
import { placeIcon, placeName } from '../tree/PlaceDialogs';
import type { DatabasePageOptions } from '../database/row-route';
import { structureAllowed, usePagesCapabilities } from '../database/capabilities';
import { BlockMenu, blockLabel, makeBlock, type BlockChoice } from './BlockMenu';
import { EditableText, fieldFor, locate, offsets, restore, type TextField, type Highlight, type InputChange } from './EditableText';
import { emptyListItemExit } from './list-exit';
import { createHistory, fit, formatUndo, invert, textChange, type Direction, type Entry, type Op, type TextOp } from './history';
import { PeerAvatars, PeerCarets, ownCursor } from './Presence';
import { Attachment, uploadAttachment } from './Attachments';
import { attachmentIdOf, deleteAttachmentWithUndo } from './delete-attachment';
import type { Notice } from '../delete-page';
import { MarkdownTable } from './MarkdownTable';
import { Notetaker, type NotetakerOwner } from '../notetaker/Notetaker';
import { Popover } from './Popover';
import { SharedMarkdown } from './SharedMarkdown';
import { isStorageLimit } from '../../../../core/plus/storage.mjs';
import { PersonalBanner, StorageBanner, StorageFullAttachment } from '../../storage/StorageBanner';
import { TrashBanner } from '../TrashBanner';
import { copyPageLink } from '../page-link';
import { refreshStorageUsage } from '../../storage/usage-store';

export type RowPage = (props: { pageId: string }) => ReactNode;
export type DatabaseTarget = { databaseId: string; viewId?: string };
export type DatabaseBlockProps = {
  client: WorkspaceClient; pageId: string; blockId: string;
  display?: 'inline' | 'linked' | 'full';
  onOpenDatabase: (target: DatabaseTarget) => void; renderRowPage: RowPage;
  /** Deletes a row (the page list's delete with the "元に戻す" notice). Absent where the person cannot delete. */
  onDeleteRow?: (rowId: string) => void;
};
export type DatabasePageProps = DatabasePageOptions & {
  client: WorkspaceClient; databaseId: string; viewId?: string; onBack: () => void; renderRowPage: RowPage;
  listOpener?: ReactNode; onShare?: () => void; onCopyLink?: () => void; onDelete?: () => void; onDeleteRow?: (rowId: string) => void; banner?: ReactNode;
};
export type DatabaseLinkPickerProps = { client: WorkspaceClient; onSelect: (target: DatabaseTarget) => void };
/** 保存容量の帯と、添付が容量で断られたときの「ストレージを管理」。client は帯が使用量を読む client（画面で 1 つ） */
export type StorageHooks = { client: WorkspaceClient; open: (tenantId: string) => void };
export type EditorOptions = {
  author?: string; workspaceName?: string; mentionNames?: string[];
  storage?: StorageHooks;
  /** 画面の下の短い通知（ファイルを消したあとの「元に戻す」）。無ければ通知は出さない */
  notify?: Notice;
  DatabaseBlock?: ComponentType<DatabaseBlockProps>; DatabasePage?: ComponentType<DatabasePageProps>;
  DatabaseLinkPicker?: ComponentType<DatabaseLinkPickerProps>;
  translate?: (key: string) => string;
};

function PageRightPaneFrame({ row, children }: { row: boolean; children: ReactNode }) {
  return row ? <>{children}</> : <RightPaneProvider>{children}</RightPaneProvider>;
}

type Menu = {
  anchor: DOMRect | HTMLElement; before?: string; field?: TextField;
  trigger?: '/' | '@'; query?: string; from?: number; to?: number;
};
type TextSelection = { anchor: DOMRect; quote: string; range: Selection; parts: (TextField & { from: number; to: number })[] };
const noComments: Comment[] = [];
const noPeers: PagePeer[] = [];
const quotaLabels: Record<string, string> = { storage: t('workspacePages.editor.storage'), pages: t('workspacePages.editor.pageCount'), 'database-rows': t('workspacePages.editor.rowCount'), 'file-size': t('workspacePages.editor.fileSize') };

function* elements(root: HTMLElement, match: (element: HTMLElement) => boolean): Generator<HTMLElement, undefined> {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node instanceof HTMLElement && match(node)) yield node;
  }
  return undefined;
}

const noSubscription = () => () => {};
const focusableTextTypes = new Set(['paragraph', 'heading', 'checklistItem', 'bulletList', 'orderedList', 'blockquote', 'pageToggle', 'pageCallout', 'codeBlock', 'mermaid', 'toggleTitle']);

function selectedText(root: HTMLElement): TextSelection | undefined {
  const selection = window.getSelection();
  if (!selection?.rangeCount || selection.isCollapsed) return;
  const range = selection.getRangeAt(0);
  if (!root.contains(range.commonAncestorContainer)) return;
  const first = fieldFor(range.startContainer);
  const last = fieldFor(range.endContainer);
  if (!first || !last) return;
  const fields = [...elements(root, element => element.dataset.wpLeaf !== undefined)];
  const parts = fields.slice(fields.indexOf(first.element), fields.indexOf(last.element) + 1)
    .flatMap(element => {
      const field = fieldFor(element);
      if (!field) return [];
      const subrange = range.cloneRange();
      if (element !== first.element) subrange.setStart(element, 0);
      if (element !== last.element) subrange.setEnd(element, element.childNodes.length);
      return [{ ...field, ...offsets(field.element, subrange) }];
    }).filter(part => part.to > part.from);
  if (!parts.length) return;
  const start = parts[0];
  const end = parts.at(-1)!;
  return { anchor: range.getBoundingClientRect(), quote: selection.toString(), parts, range: {
    start: { blockId: start.blockId, leaf: start.leaf, offset: start.from },
    end: { blockId: end.blockId, leaf: end.leaf, offset: end.to },
  } };
}

export function PageEditor({ store, doc, options, open, renderRowPage, routeBlock, listOpener, onShare, onDelete, row = false,
  expiredMove = false, withoutContract = false, openPlan, readOnlyUntil }: {
  store: PagesStore; doc: PageDocument; options: EditorOptions; open: (path: string[]) => void;
  renderRowPage: RowPage; routeBlock?: string; row?: boolean; listOpener?: ReactNode; onShare?: () => void; onDelete?: (id: string) => void;
  expiredMove?: boolean; withoutContract?: boolean; openPlan?: () => void; readOnlyUntil?: string;
}) {
  const { id } = doc;
  // The page is read and written through the client bound to the place it is kept in. A page kept on this PC has no comments (Plus's only)
  const client = store.clientOf(id);
  const place = store.placeOf(id);
  const canComment = place !== 'pc';
  const states = useStore(store, state => state.placeStates);
  const switcher = store.client.workspaces;
  const workspace = useSyncExternalStore(switcher?.subscribe ?? noSubscription, () => switcher?.subscribe ? switcher.getState() : undefined);
  // The heading names where the page is kept; in a team's workspace (Plus only) it names the team
  const team = workspace?.items?.find(item => item.id === workspace.current && item.group === 'organization')?.name;
  // Where a notetaker block lives: written next to its voice features so the recording PC's cleanup can check the block still points at them.
  // A team's workspace has no places and is kept on Plus only, so its pages are Plus's (the cleanup never deletes the files of a Plus page)
  const notetakerPlace = place ?? (team ? 'plus' : undefined);
  const notetakerOwner = (block: string): NotetakerOwner | null => notetakerPlace === 'pc' ? { place: notetakerPlace, page: id, block }
    : notetakerPlace === 'plus' ? { place: notetakerPlace, page: id, block, ...(workspace?.current ? { tenant: workspace.current } : {}) } : null;
  // A live page tells whether this person may edit it (a page shared read-only to them receives others' edits only)
  const access = useStore(store, state => state.live[id]);
  const trash = useStore(store, state => state.trashed[id]);
  const readOnly = client.readOnly || access === 'read' || Boolean(trash);
  const capabilities = usePagesCapabilities(client);
  const pages = useStore(store, state => state.pages);
  const treeReady = useStore(store, state => state.treeReady);
  const treeError = useStore(store, state => state.treeError);
  // 移動・削除で親の本文と食い違った子ページのブロックは描かず、次の保存で本文から外す（ページ自体は消さない）
  const stale = staleChildPages(doc, pages, { ready: treeReady && !treeError, pc: place === 'pc' });
  const [pageMenu, setPageMenu] = useState<PageMenuState | null>(null);
  const [moving, setMoving] = useState(false);
  const sections = Boolean(states?.pc && states.plus !== 'none');
  const moveTo = moveTargetOf({ ...doc, place }, sections, Boolean(!states || states.plus === 'ready'));
  const pending = useStore(store, state => Boolean(state.pending[id] || state.creatingUnder[id]));
  const sync = useStore(store, state => state.sync[id]);
  const error = useStore(store, state => state.errors[id] ?? state.errors[state.creatingUnder[id] ?? '']);
  const canRetry = useStore(store, state => retryable(state, id, state.creatingUnder[id]));
  const titleFocus = useStore(store, state => state.focusTitle === id);
  const comments = useStore(store, state => state.comments[id] ?? noComments);
  // The other people who have this page open (live pages only), and where each is editing
  const peers = useStore(store, state => state.presence[id]) ?? noPeers;
  const editor = useRef<HTMLDivElement>(null);
  const blockNodes = useRef(new Map<string, HTMLDivElement>());
  const pageTitle = useRef<HTMLInputElement>(null);
  const commentsButton = useRef<HTMLButtonElement>(null);
  const commentsPaneOwner = useRef<object>({}).current;
  const upload = useRef<HTMLInputElement>(null);
  const uploadTarget = useRef<{ choice: 'image' | 'file'; before?: string; replace?: string }>(null);
  const drag = useRef('');
  // Ctrl+Z / Ctrl+Shift+Z of the body (history.ts); `replaying` is true while an undo or redo writes its text into a field
  const history = useRef(createHistory());
  const replaying = useRef(false);
  const [menu, setMenu] = useState<Menu>();
  const [selected, setSelected] = useState<TextSelection>();
  const [comment, setComment] = useState<CommentTarget>();
  const [panel, showPanel] = useState(false);
  const [panelThread, setPanelThread] = useState<string>();
  const [commentExcerpts, setCommentExcerpts] = useState<ReadonlyMap<string, string>>(new Map());
  const [operations, setOperations] = useState<{ anchor: HTMLElement; blockId: string }>();
  const [links, setLinks] = useState<{ anchor: HTMLElement | DOMRect; before?: string; replace?: string }>();
  const [focusBlock, setFocusBlock] = useState('');
  const [target, setTarget] = useState<string>();
  const [source, setSource] = useState('');
  const [diagramEdit, setDiagramEdit] = useState<Record<string, boolean>>({});
  const [sendingAttachment, setSendingAttachment] = useState(false);
  const [expandCrumbs, setExpandCrumbs] = useState(false);
  // 添付が保存容量で断られたときの、ファイル名（その添付の場所に「追加できませんでした」を出す）
  const [fullAttachment, setFullAttachment] = useState<string>();
  const storage = options.storage;
  const menuId = useId();
  const author = options.author ?? t('workspacePages.editor.you');
  const lineage: typeof pages = [];
  for (let at = doc.parentId; at;) {
    const item = pages.find(page => page.id === at);
    if (!item || lineage.some(page => page.id === item.id)) break;
    lineage.unshift(item);
    at = item.parentId;
  }
  const home = place ? placeName(place) : options.workspaceName ?? team ?? t('workspacePages.pages.workspace');
  const crumbs = [
    { id: '', label: home, icon: place ? placeIcon(place) : null },
    ...lineage.map(page => ({ id: page.id, label: pageName(page), icon: <Icon name={page.kind === 'database' ? 'table' : 'page'} /> })),
    { id, label: pageName(doc), icon: <Icon name={doc.kind === 'database' ? 'table' : 'page'} /> },
  ];
  const compactCrumbs = !expandCrumbs && crumbs.length > 5
    ? [crumbs[0], { id: 'more', label: '…', icon: null }, ...crumbs.slice(-2)] : crumbs;

  function copyLink() {
    void copyPageLink({ id, place }, workspace?.current).then(copied => {
      if (copied) options.notify?.(t('chat.message.linkCopied'));
    }).catch(() => {});
  }

  useEffect(() => {
    if (row) return;
    // Ctrl+L copies this page's link (the same as the "…" menu's item), F2 renames it (focuses the title).
    // Ctrl+L acts only while the focus is in the page body or nowhere (document.body). Another field — the channel composer,
    // the right pane's comments, a database table cell (also one embedded in the body) — keeps its own keys. F2 needs the page body.
    function keys(event: globalThis.KeyboardEvent) {
      if (event.altKey || event.shiftKey || event.metaKey || isComposingKey(event)) return;
      const inBody = event.target instanceof Element && Boolean(event.target.closest('.wp-editor'));
      if (event.ctrlKey && (event.key.toLowerCase() === 'l' || event.code === 'KeyL')) {
        const inTable = event.target instanceof Element && Boolean(event.target.closest('.workspace-db'));
        if ((!inBody || inTable) && !(event.target instanceof HTMLBodyElement)) return;
        event.preventDefault();
        copyLink();
      } else if (!event.ctrlKey && event.key === 'F2' && !readOnly && inBody) {
        event.preventDefault();
        store.setState({ focusTitle: id });
      }
    }
    document.addEventListener('keydown', keys);
    return () => document.removeEventListener('keydown', keys);
  });
  const registerRowShare = useContext(RowShareRegisterContext);
  const rowShare = useRef(onShare);
  rowShare.current = onShare;
  const canShareRow = Boolean(onShare);
  useEffect(() => {
    if (!row || !registerRowShare || !canShareRow) return;
    const share = () => rowShare.current?.();
    registerRowShare(share);
    return () => registerRowShare(undefined);
  }, [row, registerRowShare, canShareRow]);

  useEffect(() => {
    if (!titleFocus || !pageTitle.current) return;
    pageTitle.current.focus();
    store.setState({ focusTitle: undefined });
  }, [store, titleFocus]);
  // another page: what was done on the one before cannot be taken back here
  useEffect(() => { history.current.clear(); }, [id]);
  useEffect(() => {
    if (!routeBlock) return;
    blockNodes.current.get(routeBlock)?.scrollIntoView({ block: 'center' });
  }, [routeBlock]);
  useEffect(() => {
    if (!panel || !editor.current) return;
    const excerpts = new Map<string, string>();
    for (const marker of elements(editor.current, element => Boolean(element.dataset.wpComment))) {
      const threadId = marker.dataset.wpComment;
      const excerpt = marker.textContent?.trim();
      if (threadId && excerpt && !excerpts.has(threadId)) excerpts.set(threadId, excerpt);
    }
    setCommentExcerpts(excerpts);
  }, [panel, comments, doc.blocks]);
  useEffect(() => {
    const field = editor.current;
    if (readOnly || !field || menu || comment) return;
    function readSelection() {
      if (field) setSelected(selectedText(field));
    }
    document.addEventListener('selectionchange', readSelection);
    return () => document.removeEventListener('selectionchange', readSelection);
  }, [menu, comment, readOnly]);
  // Where this person is editing goes to the others (only a live page that can be edited sends it; the page throttles it)
  useEffect(() => {
    const body = editor.current;
    if (readOnly || !body || access !== 'edit') return;
    let sent = 'null';
    function send() {
      const cursor = body ? ownCursor(body) : null;
      const key = JSON.stringify(cursor);
      if (key === sent) return;
      sent = key;
      store.setCursor(id, cursor);
    }
    document.addEventListener('selectionchange', send);
    send();
    return () => {
      document.removeEventListener('selectionchange', send);
      store.setCursor(id, null);
    };
  }, [id, store, readOnly, access]);

  /** Notes how to take back the edits about to be made on `current` (Ctrl+Z). `before`: text changes made with them, undone together. Once per call, even if the edit is tried again. */
  function recorder(before: Op[] = [], key?: string) {
    let recorded = false;
    return (current: PageDocument, edits: Edit[]) => {
      if (recorded || !edits.length) return;
      recorded = true;
      const undo = invert(current.blocks, edits);
      if (undo) history.current.edits([...before, { kind: 'edits', undo, redo: edits }], Date.now(), key);
      else if (before.length) history.current.edits(before, Date.now());
    };
  }

  /** store.edit that Ctrl+Z can take back */
  function run(build: (current: PageDocument) => Edit[], key?: string, historyKey?: string) {
    const note = recorder([], historyKey);
    return store.edit(id, current => {
      const edits = build(current);
      note(current, edits);
      return edits;
    }, key);
  }

  function addBlock(block: Block, before?: string, replace?: string, together: Op[] = []) {
    const insertion = store.insert(id, block, before, replace, recorder(together));
    setFocusBlock(insertion.blockId);
    return insertion;
  }

  function openMenu(anchor: HTMLElement, before?: string) {
    setSelected(undefined);
    setMenu({ anchor, before });
  }

  function closeMenu() {
    const anchor = menu?.field?.element ?? menu?.anchor;
    setMenu(undefined);
    if (anchor instanceof HTMLElement) anchor.focus({ preventScroll: true });
  }

  function onText(field: TextField, value: string, base?: string, change?: InputChange) {
    if (change && !replaying.current) history.current.text(field, change.before, value, Date.now(), change.solo);
    const pasted = change?.pasted;
    // co-editing: the typing is merged with edits that arrived meanwhile, and the field shows the result
    const merged = store.typeText(id, field, value, base);
    if (merged === undefined) void store.writeText(id, field, value);
    // the menus follow what is typed; a pasted text (an address with a `/` in it) never opens one
    if (pasted) setMenu(undefined);
    else followCommand(field, value);
    return merged;
  }

  /** A pasted address is a link to itself */
  function linkText(field: TextField, at: number, length: number, href: string) {
    if (readOnly) return;
    void store.edit(id, () => [{ blockId: field.blockId, path: field.path, segment: field.segment,
      type: 'format', at, length, mark: 'link', attrs: { href } }]);
  }

  function followCommand(field: TextField, value: string) {
    const caret = window.getSelection();
    if (replaying.current || field.element.closest('pre') || !caret?.rangeCount || !field.element.contains(caret.focusNode) || !caret.isCollapsed) {
      setMenu(undefined);
      return;
    }
    const range = caret.getRangeAt(0);
    const { from: to } = offsets(field.element, range);
    const before = value.slice(0, to);
    const command = /([/@])([^/@\s]*)$/u.exec(before);
    // a `/` opens the block menu only at the start of a line or after a space (not inside `https://…/docs`)
    const inWord = command?.[1] === '/' && command.index > 0 && !/\s/u.test(before[command.index - 1]);
    if (!command || inWord || (command[1] === '@' && !options.mentionNames?.length)) {
      setMenu(undefined);
      return;
    }
    setSelected(undefined);
    setMenu({ anchor: field.element, field, trigger: command[1] as '/' | '@', query: command[2],
      from: to - command[2].length - 1, to });
  }

  function after(blockId: string) {
    const index = doc.blocks.findIndex(block => block.attrs?.blockId === blockId);
    return doc.blocks[index + 1]?.attrs?.blockId;
  }

  function choose(choice: BlockChoice) {
    if (!menu) return;
    const { anchor, field, from = 0, to = 0 } = menu;
    let before = menu.before;
    let replace: string | undefined;
    // the command's text ("/h") taken out of the field: a step of Ctrl+Z, together with the block it makes when that is added here
    const removed: Op[] = [];
    if (field) {
      const value = field.element.textContent ?? '';
      const next = value.slice(0, from) + value.slice(to);
      const active = doc.blocks.find(block => block.attrs?.blockId === field.blockId);
      if (!next && active?.type === 'paragraph' && segments(active).length === 1
        && !['childPage', 'databaseView'].includes(choice)) replace = field.blockId;
      else {
        field.element.textContent = next;
        void store.writeText(id, field, next);
        const change = textChange(field, value, next);
        if (change) removed.push(change);
      }
      before = after(field.blockId);
    }
    setMenu(undefined);
    const direct = !['childPage', 'databaseView', 'linked', 'image', 'file'].includes(choice);
    if (removed.length && !direct) history.current.edits(removed, Date.now());
    if (choice === 'childPage' || choice === 'databaseView') {
      const child = store.create(id, choice === 'databaseView', choice === 'databaseView', before);
      open([child.id]);
    } else if (choice === 'linked') {
      setLinks({ anchor, before, replace });
    } else if (choice === 'image' || choice === 'file') {
      uploadTarget.current = { choice, before, replace };
      if (upload.current) {
        upload.current.accept = choice === 'image' ? 'image/*' : '';
        upload.current.click();
      }
    } else addBlock(makeBlock(choice), before, replace, removed);
  }

  function mention(name: string) {
    const field = menu?.field;
    if (!field || menu.from === undefined || menu.to === undefined) return;
    const value = field.element.textContent ?? '';
    const text = '@' + name;
    const next = value.slice(0, menu.from) + text + ' ' + value.slice(menu.to);
    const at = menu.from;
    field.element.textContent = next;
    void store.writeText(id, field, next);
    const markEdit: Edit = { blockId: field.blockId, path: field.path, segment: field.segment,
      type: 'format', at, length: text.length, mark: 'mention', attrs: { name } };
    void store.edit(id, () => [markEdit]);
    // taking the text back takes the mark with it; doing it again needs the mark put on again
    const change = textChange(field, value, next);
    if (change) history.current.edits([change, { kind: 'edits', undo: [], redo: [markEdit] }], Date.now());
    closeMenu();
    restore(field.element, at + text.length + 1);
  }

  function exitEmptyListItem(field: TextField, block: Block) {
    const index = doc.blocks.findIndex(item => item.attrs?.blockId === field.blockId);
    if (index < 0) return false;
    const change = emptyListItemExit(block, field.path, index);
    if (!change) return false;
    setFocusBlock(change.focusBlock);
    void run(() => change.edits);
    return true;
  }

  function removeEmptyParagraph(field: TextField, block: Block) {
    const index = doc.blocks.findIndex(item => item.attrs?.blockId === field.blockId);
    if (block.type !== 'paragraph' || index < 0) return false;
    const previous = doc.blocks.slice(0, index).reverse().find(item =>
      item.attrs?.blockId && focusableTextTypes.has(item.type) && !stale.has(item.attrs.blockId));
    const previousId = previous?.attrs?.blockId;
    if (!previousId) return false;
    setFocusBlock(previousId);
    void run(() => [{ type: 'delete', blockId: field.blockId }]);
    return true;
  }

  function textKey(event: KeyboardEvent, field: TextField) {
    if (event.altKey && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'm') {
      const selection = editor.current && selectedText(editor.current);
      if (selection) { event.preventDefault(); setComment(selection); setSelected(undefined); }
      return;
    }
    if (event.altKey && ['ArrowDown', 'ArrowUp'].includes(event.key)) {
      event.preventDefault();
      moveBlock(field.blockId, event.key === 'ArrowDown' ? 1 : -1);
      return;
    }
    const block = doc.blocks.find(item => item.attrs?.blockId === field.blockId);
    const type = block?.type;
    const value = field.element.textContent ?? '';
    if (event.key === 'Backspace') {
      if (!value && block && (type === 'checklistItem' || type === 'bulletList' || type === 'orderedList') && exitEmptyListItem(field, block)) event.preventDefault();
      else if (!value && block && removeEmptyParagraph(field, block)) event.preventDefault();
      return;
    }
    if (event.key !== 'Enter') return;
    event.preventDefault();
    if (!value && block && (type === 'checklistItem' || type === 'bulletList' || type === 'orderedList') && exitEmptyListItem(field, block)) return;
    const range = window.getSelection();
    const position = range?.rangeCount ? offsets(field.element, range.getRangeAt(0)) : { from: value.length, to: value.length };
    const prefix = value.slice(0, position.from);
    const suffix = value.slice(position.to);
    field.element.textContent = prefix;
    void store.writeText(id, field, prefix);
    const split = textChange(field, value, prefix);
    const next = type === 'checklistItem' ? { ...paragraph(suffix), type, attrs: { checked: false } }
      : (type === 'bulletList' || type === 'orderedList') && prefix
        ? { type, attrs: type === 'orderedList' ? { start: (block?.attrs?.start ?? 1) + (block?.content?.length ?? 1) } : undefined,
            content: [{ type: 'listItem', content: [paragraph(suffix)] }] } : paragraph(suffix);
    addBlock(next, after(field.blockId), undefined, split ? [split] : []);
  }

  function moveBlock(blockId: string, direction: number) {
    setOperations(undefined);
    setFocusBlock(blockId);
    void run(current => {
      const index = current.blocks.findIndex(block => block.attrs?.blockId === blockId);
      const at = index + direction;
      return index < 0 || at < 0 || at >= current.blocks.length ? [] : [{ type: 'move', blockId, at }];
    });
  }

  function fieldOf(target: Segment) {
    if (!editor.current) return;
    const path = target.path.join('.');
    for (const element of elements(editor.current, candidate => candidate.dataset.wpLeaf !== undefined)) {
      const field = fieldFor(element);
      if (field && field.blockId === target.blockId && field.segment === target.segment && field.path.join('.') === path) return field;
    }
  }

  /**
   * Takes back (or does again) a text change in its field, in the field's own text so marks around it stay, then lets the field's
   * input handler save it as it does for typing (live or not, with the caret where the change was). False when the text is no longer there.
   */
  function replayText(op: TextOp, direction: Direction) {
    const field = fieldOf(op.target);
    if (!field) return false;
    const [expected, put] = direction === 'undo' ? [op.inserted, op.removed] : [op.removed, op.inserted];
    const text = field.element.textContent ?? '';
    let at = Math.min(op.at, text.length);
    if (expected && text.slice(op.at, op.at + expected.length) !== expected) {
      // others' edits or later changes moved it: the nearest place the same text is
      const found = [text.lastIndexOf(expected, op.at), text.indexOf(expected, op.at)].filter(index => index >= 0);
      if (!found.length) return false;
      at = found.reduce((best, index) => Math.abs(index - op.at) < Math.abs(best - op.at) ? index : best);
    }
    const range = document.createRange();
    range.setStart(...locate(field.element, at));
    range.setEnd(...locate(field.element, at + expected.length));
    range.deleteContents();
    if (put) range.insertNode(new Text(put));
    field.element.focus({ preventScroll: true });
    restore(field.element, at + put.length);
    replaying.current = true;
    try {
      field.element.dispatchEvent(new Event('input', { bubbles: true }));
    } finally {
      replaying.current = false;
    }
    return true;
  }

  /** Applies one entry. False when none of it could be (the page has changed so that it no longer fits). */
  function replay(entry: Entry, direction: Direction) {
    let applied = false;
    for (const op of direction === 'undo' ? [...entry.ops].reverse() : entry.ops) {
      if (op.kind === 'text') {
        if (replayText(op, direction)) applied = true;
        continue;
      }
      const edits = direction === 'undo' ? op.undo : op.redo;
      if (!edits.length) continue;
      let fitted: Edit[] = [];
      void store.edit(id, current => (fitted = fit(current.blocks, edits)));
      if (!fitted.length && access) continue; // a live page has run it already: nothing fits
      applied = true;
      const inserted = edits.find(edit => edit.type === 'insert');
      if (inserted?.type === 'insert') setFocusBlock(inserted.block.attrs?.blockId ?? '');
    }
    return applied;
  }

  /** Ctrl+Z / Ctrl+Shift+Z: the newest thing that can still be taken back / done again */
  function step(direction: Direction) {
    for (let entry = history.current.pop(direction); entry; entry = history.current.pop(direction)) {
      if (replay(entry, direction)) {
        history.current.settle(entry, direction);
        return;
      }
    }
  }

  /**
   * The body's keys: Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y, and Ctrl+B / I / U / E for the marks (⌘ on a Mac). They are taken here so that
   * the app's own shortcuts (Ctrl+B opens and closes the left side) do not act on them while the body is being edited.
   */
  function bodyKey(event: KeyboardEvent<HTMLDivElement>) {
    if (readOnly || event.altKey || isComposingKey(event.nativeEvent)) return;
    const mac = isMac();
    if (!(mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)) return;
    const key = event.key.toLowerCase();
    const target = event.target as HTMLElement;
    // a table cell, the language box, a checkbox: they keep the browser's own undo
    const field = target.closest('[data-wp-leaf]');
    if (!field && target.closest('input, textarea, select, [contenteditable]')) return;
    const mark = { b: 'bold', i: 'italic', u: 'underline', e: 'code' }[key];
    if (key === 'z' || (key === 'y' && !mac && !event.shiftKey)) {
      event.preventDefault();
      event.stopPropagation();
      step(key === 'y' || event.shiftKey ? 'redo' : 'undo');
    } else if (mark && field && !event.shiftKey) {
      event.preventDefault();
      event.stopPropagation();
      const picked = editor.current && selectedText(editor.current);
      if (picked) format(mark, picked);
    }
  }

  /** A link in the text: pages of this app open the way the tree and child-page blocks open them, the rest goes out of the app */
  function openLink(href: string) {
    const action = textLinkAction(href, { href: window.location.href, origin: window.location.origin });
    if (action?.kind === 'app') {
      if (action.route.area === 'pages' && action.route.path.length) open(action.route.path);
      else window.location.hash = action.hash;
    } else if (action?.kind === 'external') openExternalLink(action.url);
    else if (action?.kind === 'mail') openMailLink(action.url);
  }

  function openThread(threadId: string, anchor: HTMLElement) {
    const marker = editor.current && elements(editor.current, element => element.dataset.wpComment === threadId).next().value;
    setSelected(undefined);
    setComment({ anchor: marker ?? anchor, quote: marker?.textContent ?? undefined, threadId });
  }

  function linkDatabase({ databaseId, viewId }: DatabaseTarget) {
    if (!links) return;
    if (viewId) {
      addBlock({ type: 'databaseView', attrs: { databaseId, viewId, display: 'linked' } }, links.before, links.replace);
      setLinks(undefined);
      return;
    }
    void client.request<{ views: { id: string }[] }>('getDatabase', { id: databaseId }).then(database => {
      if (database.views[0]) linkDatabase({ databaseId, viewId: database.views[0].id });
    }).catch(() => store.setState(state => ({ errors: { ...state.errors, [id]: t('workspacePages.editor.databaseOpenFailed') } })));
  }

  /** Turns `mark` on over the selection, or off when the selection is in it already (the toolbar's buttons and Ctrl+B / I / U / E) */
  function format(mark: string, picked = selected) {
    if (!picked) return;
    const tag = { bold: 'strong', italic: 'em', underline: 'u', code: 'code' }[mark];
    const selection = window.getSelection();
    const anchor = selection?.anchorNode;
    const remove = tag && anchor?.parentElement?.closest(tag);
    const redo: Edit[] = picked.parts.map(({ blockId, path, segment, from, to }) => ({
      type: 'format', blockId, path, segment, at: from, length: to - from, mark, attrs: remove ? null : {},
    }));
    const undo = formatUndo(doc.blocks, picked.parts, mark);
    history.current.edits([{ kind: 'edits', undo, redo }], Date.now());
    void store.edit(id, () => redo);
    setSelected(undefined);
  }

  function highlights(blockId: string, leaf: number, length: number): Highlight[] {
    const index = doc.blocks.findIndex(block => block.attrs?.blockId === blockId);
    return comments.flatMap(thread => {
      if (thread.threadId || thread.resolvedAt || !thread.selection) return [];
      const { start, end } = thread.selection;
      const first = doc.blocks.findIndex(block => block.attrs?.blockId === start.blockId);
      const last = doc.blocks.findIndex(block => block.attrs?.blockId === end.blockId);
      if (first < 0 || last < 0 || index < first || index > last
        || (index === first && leaf < start.leaf) || (index === last && leaf > end.leaf)) return [];
      return [{ id: thread.id, from: index === first && leaf === start.leaf ? start.offset : 0,
        to: index === last && leaf === end.leaf ? end.offset : length }];
    });
  }

  function renderBlock(block: Block, blockId: string, path: number[], cursor: { leaf: number; focused: boolean }): ReactNode {
    const { type, attrs = {} } = block;
    const children = () => (block.content ?? []).map((item, index) =>
      <Fragment key={index}>{renderBlock(item, blockId, [...path, index], cursor)}</Fragment>);
    // 参照先が読めない・無い・ごみ箱のとき（references が null）は、名前も中身も出さず、押しても開かない 1 行にする。ブロックは残り、選ぶ・動かす・消すはできる
    const hidden = hiddenReference(doc.references, block);
    if (hidden) {
      const label = hidden === 'page' ? t('workspacePages.editor.hiddenPage')
        : hidden === 'database' ? t('workspacePages.editor.hiddenDatabase') : t('workspacePages.editor.hiddenFile');
      return <p className="wp-hidden" data-hidden-reference={hidden}><Icon name="lock" />{label}</p>;
    }
    function field(placeholder?: string) {
      return segments(block).map((parts, segment) => {
        const leaf = cursor.leaf;
        if (parts.length) cursor.leaf++;
        const focus = focusBlock === blockId && !cursor.focused;
        cursor.focused = true;
        return <Fragment key={segment}>{segment > 0 && <br />}
          <EditableText target={{ blockId, path, segment }} leaf={leaf} parts={parts} focus={focus}
            label={blockLabel(type)} placeholder={placeholder} multiline={type === 'codeBlock' || type === 'mermaid'} readOnly={readOnly} live={Boolean(access)}
            highlights={highlights(blockId, leaf, parts.reduce((length, part) => length + (part.text?.length ?? 0), 0))}
            menuId={menu?.field?.blockId === blockId && menu.field.segment === segment && menu.field.path.join('.') === path.join('.') ? menuId : undefined}
            onValue={onText} onKey={textKey} onThread={openThread} onLink={openLink} onUrl={linkText} />
        </Fragment>;
      });
    }
    // `historyKey`: changes of the same kind within a pause (typing in a cell) are one Ctrl+Z
    const attributes = (patch: Block['attrs'], key?: string, historyKey?: string) => {
      void run(() => [{ type: 'attributes', blockId, attributes: patch }], key, historyKey);
    };
    switch (type) {
      case 'paragraph': return <p>{field(t('workspacePages.editor.enterText'))}</p>;
      case 'heading': {
        const Heading = (`h${attrs.level ?? 2}`) as 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6';
        return <Heading>{field(t('workspacePages.editor.heading'))}</Heading>;
      }
      case 'bulletList': return <ul>{children()}</ul>;
      case 'orderedList': return <ol start={attrs.start}>{children()}</ol>;
      case 'listItem': return <li>{children()}</li>;
      case 'blockquote': return <blockquote>{children()}</blockquote>;
      case 'toggleTitle': return field();
      case 'pageToggle': return <details><summary>{renderBlock(block.content?.[0] ?? paragraph(), blockId, [...path, 0], cursor)}</summary>
        {(block.content ?? []).slice(1).map((item, index) => <Fragment key={index}>{renderBlock(item, blockId, [...path, index + 1], cursor)}</Fragment>)}</details>;
      case 'pageCallout': return <div className="wp-callout">{children()}</div>;
      case 'checklistItem': return <div className="wp-check">
        <Input type="checkbox" aria-label={t('workspacePages.properties.done')} checked={!!attrs.checked} disabled={readOnly} onChange={event => attributes({ checked: event.target.checked })} />
        {field(t('workspacePages.editor.enterItem'))}
      </div>;
      case 'codeBlock':
      case 'mermaid': {
        const mermaid = type === 'mermaid' || attrs.language === 'mermaid';
        const source = segments(block).map(parts => parts.map(part => part.text ?? '').join('')).join('\n');
        const fenceLength = Math.max(2, ...Array.from(source.matchAll(/\x60+/g), match => match[0].length)) + 1;
        const fence = '\x60'.repeat(fenceLength);
        const markdown = fence + 'mermaid\n' + source + '\n' + fence;
        return <div className="wp-code" data-diagram={mermaid || undefined}>
          <div className="wp-code-tools">
            {type === 'codeBlock' ? <Input aria-label={t('workspacePages.editor.codeLanguage')} placeholder={t('workspacePages.editor.language')} value={attrs.language ?? ''}
              readOnly={readOnly} onChange={event => attributes({ language: event.target.value }, blockId + ':language', blockId + ':language')} /> : <small>mermaid</small>}
            {mermaid && source && <>
              <Button type="button" onClick={() => setDiagramEdit(previous => ({ ...previous, [blockId]: !previous[blockId] }))}
                aria-pressed={!!diagramEdit[blockId]}><Icon name="code" />{readOnly ? t('app.frame.viewCode') : t('workspacePages.editor.editCode')}</Button>
            </>}
          </div>
          {mermaid && source && !diagramEdit[blockId] ? <SharedMarkdown source={markdown} translate={options.translate} />
            : <pre><code>{field(mermaid ? t('workspacePages.editor.enterMermaid') : t('workspacePages.editor.enterCode'))}</code></pre>}
        </div>;
      }
      case 'horizontalRule': return <hr />;
      case 'markdownTable': return <MarkdownTable attrs={attrs} write={readOnly ? undefined : patch => attributes(patch, blockId + ':table', blockId + ':table')} />;
      // the notetaker's own writes (a recording's progress and results) are not a person's edits: Ctrl+Z leaves them alone
      case 'notetaker': return <Notetaker attrs={attrs} write={readOnly ? undefined : (patch, key) => {
        void store.edit(id, () => [{ type: 'attributes', blockId, attributes: patch as Block['attrs'] }], key ? `${blockId}:${key}` : undefined);
      }}
        owner={notetakerOwner(blockId)} />;
      case 'image':
      case 'file': return <Attachment attrs={attrs} image={type === 'image'} client={client} pageId={id} />;
      case 'childPage': {
        const child = pages.find(page => page.id === attrs.pageId);
        // 行き先がツリーに無い（Plus では、消した・権限が無い・ごみ箱を区別できない）。読めないページと同じ 1 つの表示にする
        if (attrs.pageId && treeReady && !treeError && !child) return <p className="wp-hidden" data-hidden-reference="page"><Icon name="lock" />{t('workspacePages.editor.hiddenPage')}</p>;
        return <Button type="button" className="wp-page-link" disabled={!attrs.pageId}
          onClick={() => attrs.pageId && open([attrs.pageId])}>
          <Icon name="page" />{child ? pageName(child) : t('workspacePages.editor.childPage')}<Icon name="right" />
        </Button>;
      }
      case 'databaseView': {
        const Database = options.DatabaseBlock;
        const database = pages.find(page => page.id === attrs.databaseId);
        return Database
          ? <Database client={client} pageId={id} blockId={blockId} display={attrs.display}
            onOpenDatabase={({ databaseId, viewId }) => open(viewId ? [databaseId, viewId] : [databaseId])}
            renderRowPage={renderRowPage} onDeleteRow={onDelete} />
          : <Button type="button" className="wp-page-link" disabled={!attrs.databaseId}
            onClick={() => attrs.databaseId && open(attrs.viewId ? [attrs.databaseId, attrs.viewId] : [attrs.databaseId])}>
            <Icon name="table" />{database ? pageName(database) : t('workspacePages.database.title')}<Icon name="right" />
          </Button>;
      }
      // 新しい版の Pleiad が持つブロック。この版は読めないので、場所だけ示す（編集・削除・並べ替えの入口は出さない）
      default: return <p className="wp-unknown" data-block-type={type}>{t('workspacePages.editor.unknownBlock')}</p>;
    }
  }

  /** Where a dragged block goes when it is dropped on the block `blockId`: above it for the upper half, below it (above the next block, or the end) for the lower half. */
  function dropBefore(blockId: string, event: DragEvent<HTMLElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    if (event.clientY < box.top + box.height / 2) return blockId;
    const index = doc.blocks.findIndex(block => block.attrs?.blockId === blockId);
    return doc.blocks.slice(index + 1).find(block => block.attrs?.blockId && !stale.has(block.attrs.blockId))?.attrs?.blockId;
  }

  function dragOver(event: DragEvent<HTMLElement>, before?: string) {
    if (!drag.current) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = 'move';
    setTarget(before ?? 'end');
  }

  function dropAt(event: DragEvent<HTMLElement>, before?: string) {
    event.preventDefault();
    event.stopPropagation();
    const blockId = drag.current;
    drag.current = '';
    setTarget(undefined);
    setSource('');
    if (blockId && before !== blockId) void run(current => {
      const siblings = current.blocks.filter(block => block.attrs?.blockId !== blockId);
      const index = siblings.findIndex(block => block.attrs?.blockId === before);
      return [{ type: 'move', blockId, at: index < 0 ? siblings.length : index }];
    });
  }

  function insertGap(before?: string) {
    return <div className="wp-block-gap" data-target={target === (before ?? 'end') || undefined}
      onDragOver={event => dragOver(event, before)} onDragLeave={() => setTarget(undefined)}
      onDrop={event => dropAt(event, before)}>
      <Button type="button" className="wp-insert" aria-label={before ? t('workspacePages.editor.insertBlockHere') : t('workspacePages.editor.appendBlock')}
        onClick={event => openMenu(event.currentTarget, before)}><Icon name="plus" /></Button>
    </div>;
  }

  const quota = sync?.quota && quotaLabels[sync.quota.kind];
  const status = readOnlyUntil ? t('workspacePages.move.readOnlyUntil', { date: readOnlyUntil })
    : sync?.status === 'quota-exceeded' ? (quota ? t('workspacePages.editor.namedQuotaExceeded', { quota }) : t('workspacePages.editor.quotaExceeded'))
    : pending || sync?.dirty ? t('workspacePages.actions.pending') : t('workspacePages.editor.saved');
  const LinkPicker = options.DatabaseLinkPicker;
  return <PageRightPaneFrame row={row}><div className={trash ? 'wp-editor in-trash' : 'wp-editor'}>
    {!row && <header className="wp-top">
      {listOpener}
      <nav className="wp-crumbs" aria-label={t('workspacePages.pages.breadcrumb')}>
        {compactCrumbs.map((crumb, index) => <Fragment key={crumb.id || 'home'}>
          {index > 0 && <span className="wp-crumb-sep" aria-hidden="true">/</span>}
          {crumb.id === 'more'
            ? <Button type="button" className="wp-crumb wp-crumb-more" aria-label={t('workspacePages.pages.showFullPath')} onClick={() => setExpandCrumbs(true)}>…</Button>
            : index === compactCrumbs.length - 1
              ? <span className="wp-crumb" aria-current="page">{crumb.icon}{crumb.label}</span>
              : crumb.id
                ? <Button type="button" className="wp-crumb" onClick={() => open([crumb.id])}>{crumb.icon}{crumb.label}</Button>
                : <span className="wp-crumb wp-crumb-home">{crumb.icon}{crumb.label}</span>}
        </Fragment>)}
      </nav>
      <BackToChat />
      {expiredMove && moveTo === 'pc' && <Button type="button" className="btn" onClick={() => setMoving(true)}>{t('workspacePages.move.toPc')}</Button>}
      {!expiredMove && onShare && <Button type="button" className="btn" onClick={onShare}>{t('workspacePages.sharing.title')}</Button>}
      {(onDelete || onShare || moveTo) && <Button type="button" className="wp-icon-button" aria-haspopup="menu" aria-expanded={Boolean(pageMenu)}
        aria-label={t('workspacePages.pages.pageActions')}
        onClick={event => setPageMenu({ anchor: below(event.currentTarget), opener: event.currentTarget })}><Icon name="more" /></Button>}
      {canComment && <Button ref={commentsButton} type="button" className="wp-icon-button" aria-label={t('workspacePages.comments.title')} aria-expanded={panel} aria-pressed={panel}
        onClick={() => showPanel(!panel)}><Icon name="comment" /></Button>}
    </header>}
    {pageMenu && <PageMenu state={pageMenu} onClose={() => setPageMenu(null)}
      onRename={readOnly ? undefined : () => store.setState({ focusTitle: id })}
      onCopyLink={copyLink}
      onMove={moveTo ? () => { setMoving(true); setPageMenu(null); } : undefined}
      moveLabel={moveTo ? t(moveTo === 'pc' ? 'workspacePages.move.toPc' : 'workspacePages.move.toPlus') : undefined} moveTo={moveTo}
      onDelete={onDelete && (() => onDelete(id))} />}
    {moving && moveTo && <MoveDialog store={store} pages={[{ ...doc, place }]} to={moveTo} openPlan={openPlan} onClose={() => setMoving(false)} onOpen={next => open([next])} />}
    {!row && <PersonalBanner />}
    {!row && storage && <StorageBanner client={storage.client} openStorage={storage.open} />}
    {trash && <TrashBanner store={store} deletion={trash} open={open} notify={options.notify} />}
    {withoutContract && <div className="wp-contract-blocked">
      <h2>{t('workspacePages.move.noContractTitle')}</h2>
      <div className="wp-contract-actions">
        <Button type="button" className="btn btn-primary" onClick={() => setMoving(true)}>{t('workspacePages.move.toPc')}</Button>
        {openPlan && <Button type="button" className="btn" onClick={openPlan}>{t('settings.plus.getPlus')}</Button>}
      </div>
    </div>}
    <div className="wp-scroll" hidden={withoutContract}>
      <article className="wp-document">
        {!row && <>
          <PageTitleField readOnly={readOnly} inputRef={pageTitle}
            label={doc.kind === 'database' ? t('workspacePages.database.name') : t('workspacePages.editor.pageTitle')}
            placeholder={pageName({ ...doc, title: '' })} value={doc.title}
            onCommit={next => store.rename(id, next)}
            onEnter={() => {
              if (editor.current && doc.blocks.length) {
                const field = elements(editor.current, element => element.isContentEditable || element.classList.contains('wp-page-link')).next().value;
                field?.focus();
              }
              else addBlock(paragraph());
            }} />
          {readOnly ? <div className="wp-meta">{t('app.frame.readOnlyPage')}<PeerAvatars peers={peers} /></div> :
            <div className="wp-meta"><span className="wp-avatar" aria-hidden="true">{[...author].slice(0, 2).join('')}</span>
              <span>{author}</span><span aria-hidden="true">·</span><span role="status">{status}</span><PeerAvatars peers={peers} /></div>}
        </>}
        {error && <p role="alert" className="wp-error">{error} {canRetry && <Button type="button" onClick={() => store.retry(id)}>{t('workspacePages.actions.retry')}</Button>}</p>}
        <div ref={editor} className="wp-blocks" aria-label={t('workspacePages.editor.pageBody')} onKeyDown={bodyKey}
          onBlur={event => { if (event.target === menu?.field?.element) setMenu(undefined); }}>
          {doc.blocks.map(block => {
            const blockId = block.attrs?.blockId;
            if (!blockId || stale.has(blockId)) return null;
            const threads = comments.filter(thread => !thread.threadId && !thread.resolvedAt && thread.blockId === blockId);
            return <Fragment key={blockId}>{!readOnly && insertGap(blockId)}
              <div ref={node => { if (node) blockNodes.current.set(blockId, node); else blockNodes.current.delete(blockId); }}
                className="wp-block" data-wp-block={blockId} data-grabbed={source === blockId || undefined}
                onDragOver={readOnly ? undefined : event => dragOver(event, dropBefore(blockId, event))}
                onDrop={readOnly ? undefined : event => dropAt(event, dropBefore(blockId, event))}>
                {!readOnly && isKnownBlock(block.type) && <Button type="button" className="wp-block-handle" aria-label={t('workspacePages.editor.namedBlockActions', { block: blockLabel(block.type) })} draggable
                  onDragStart={event => {
                    drag.current = blockId;
                    setSource(blockId);
                    event.dataTransfer.setData('text/plain', blockLabel(block.type));
                    event.dataTransfer.effectAllowed = 'move';
                  }}
                  onDragEnd={() => { drag.current = ''; setSource(''); setTarget(undefined); }}
                  onClick={event => setOperations({ anchor: event.currentTarget, blockId })}
                  onKeyDown={event => {
                    if (!event.altKey || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
                    event.preventDefault();
                    moveBlock(blockId, event.key === 'ArrowUp' ? -1 : 1);
                  }}><Icon name="grip" /></Button>}
                {renderBlock(block, blockId, [], { leaf: 0, focused: false })}
                {threads.length > 0 && <Button type="button" className="wp-comment-marker" aria-label={t('workspacePages.comments.count', { commentCount: threads.length })}
                  onClick={event => {
                    setPanelThread(threads[0]?.id);
                    showPanel(true);
                  }}><Icon name="comment" /><span aria-hidden="true">{threads.length}</span></Button>}
              </div>
            </Fragment>;
          })}
          {!readOnly && <>
            {insertGap()}
            <Button type="button" className="wp-icon-button wp-end-add" aria-label={t('workspacePages.editor.addBlock')}
              onClick={event => openMenu(event.currentTarget)}><Icon name="plus" /></Button>
          </>}
          <PeerCarets root={editor} peers={peers} version={doc.blocks} />
        </div>
        <Input hidden ref={upload} type="file" onChange={event => {
          const file = event.target.files?.[0];
          const place = uploadTarget.current;
          event.target.value = '';
          if (!file || !place) return;
          const attachmentId = newId();
          setSendingAttachment(true);
          setFullAttachment(undefined);
          // A host that decides the attachment's id (Plus) answers with it; the block must point at that one.
          // The name is the one the host kept (Plus shortens a long name; the page format refuses a block name over its limit)
          void uploadAttachment(client, id, file, attachmentId).then(saved => {
            const name = saved?.name ?? file.name;
            addBlock({ type: place.choice, attrs: { attachmentId: saved?.id ?? attachmentId, name, alt: name } }, place.before, place.replace);
          }).catch(error => {
            // 保存容量がいっぱいで断られた（413）ときは、その添付の場所に理由と「ストレージを管理」を出す。ほかの失敗は今までどおり
            if (storage && isStorageLimit(error)) setFullAttachment(file.name);
            else store.setState(state => ({ errors: { ...state.errors, [id]: t('workspacePages.editor.fileSaveFailed') } }));
          }).finally(() => {
            setSendingAttachment(false);
            // 足した・断られた、どちらでも使用量が変わっている（帯の段が上がる）。読めなければ何も出さない
            refreshStorageUsage(storage?.client);
          });
        }} />
        {sendingAttachment && <p role="status">{t('workspacePages.editor.savingFile')}</p>}
        {storage && fullAttachment !== undefined && <StorageFullAttachment name={fullAttachment}
          openStorage={() => storage.open(storage.client.workspaces?.getState().current ?? '')} />}
      </article>
    </div>
    {panel && <RightPanePortal owner={commentsPaneOwner} spec={{
      kind: 'comments',
      label: t('workspacePages.comments.all'),
      heading: <h2>{t('workspacePages.comments.title')}</h2>,
      onClose: () => showPanel(false),
      returnFocus: () => commentsButton.current?.focus({ preventScroll: true }),
      closeLabel: t('workspacePages.comments.close'),
      className: 'wp-right-pane-comments-pane',
      bodyClassName: 'wp-right-pane-comments',
    }}>
      <CommentsPanel comments={comments} excerpts={commentExcerpts} selected={panelThread}
        open={(threadId, anchor) => { setPanelThread(threadId); openThread(threadId, anchor); }}
        post={readOnly ? undefined : body => store.postComment(id, author, body, {}).then(() => undefined)}
        resolve={readOnly ? undefined : (threadId, resolved) => { void store.resolveComment(id, threadId, resolved); }} />
    </RightPanePortal>}
    {menu && <BlockMenu key={menu.field ? menu.trigger + (menu.query ?? '') : 'insert'} id={menuId}
      anchor={menu.anchor} query={menu.query ?? ''} choose={choose} close={closeMenu} allowed={capabilities.blocks}
      hidden={structureAllowed(capabilities) ? undefined : ['childPage', 'databaseView']}
      manual={!menu.field} mention={mention} mentionNames={menu.trigger === '@' ? options.mentionNames : undefined} />}
    {selected && !menu && !comment && <Popover anchor={selected.anchor} role="toolbar" label={t('workspacePages.editor.formatting')} above
      className="wp-format" close={() => setSelected(undefined)}>
      <Button type="button" aria-label={t('workspacePages.editor.bold')} onPointerDown={event => event.preventDefault()} onClick={() => format('bold')}><strong>B</strong></Button>
      <Button type="button" aria-label={t('workspacePages.editor.italic')} onPointerDown={event => event.preventDefault()} onClick={() => format('italic')}><em>I</em></Button>
      <Button type="button" aria-label={t('workspacePages.editor.underline')} onPointerDown={event => event.preventDefault()} onClick={() => format('underline')}><u>U</u></Button>
      <Button type="button" aria-label={t('workspacePages.editor.inlineCode')} onPointerDown={event => event.preventDefault()} onClick={() => format('code')}><Icon name="code" /></Button>
      {canComment && <Button type="button" onPointerDown={event => event.preventDefault()} onClick={() => {
        setComment(selected);
        setSelected(undefined);
      }}><Icon name="comment" />{t('workspacePages.comments.title')}</Button>}
    </Popover>}
    {comment && <CommentPopover target={comment} comments={comments} close={() => {
      if (comment.anchor instanceof HTMLElement) comment.anchor.focus({ preventScroll: true });
      else commentsButton.current?.focus({ preventScroll: true });
      setComment(undefined);
    }} post={readOnly ? undefined : (body, { range, threadId, blockId, anchor }) => {
      return store.postComment(id, author, body, { range, threadId, blockId }).then(postedId => {
        if (threadId) return;
        setComment(current => current === comment ? { ...current, threadId: postedId, anchor } : current);
      });
    }} resolve={readOnly ? undefined : (threadId, resolved) => { void store.resolveComment(id, threadId, resolved); }} />}
    {operations && <Popover anchor={operations.anchor} role="dialog" label={t('workspacePages.editor.blockActions')} className="wp-actions"
      close={() => { operations.anchor.focus(); setOperations(undefined); }}>
      {canComment && <Button type="button" autoFocus onClick={() => { setComment({ anchor: operations.anchor, blockId: operations.blockId }); setOperations(undefined); }}>{t('workspacePages.comments.add')}</Button>}
      <Button type="button" autoFocus={!canComment} onClick={() => moveBlock(operations.blockId, -1)}>{t('workspacePages.editor.moveUp')}</Button>
      <Button type="button" onClick={() => moveBlock(operations.blockId, 1)}>{t('workspacePages.editor.moveDown')}</Button>
      <Button type="button" onClick={() => {
        // the copy's id is given when the edit is made: it is found by what the page has that it did not (then Ctrl+Z deletes it)
        const known = new Set(doc.blocks.map(block => block.attrs?.blockId));
        void store.edit(id, current => [{ type: 'duplicate', blockId: operations.blockId,
          at: current.blocks.findIndex(block => block.attrs?.blockId === operations.blockId) + 1 }]).then(() => {
          const blocks = store.getState().docs[id]?.blocks ?? [];
          const at = blocks.findIndex(block => block.attrs?.blockId && !known.has(block.attrs.blockId));
          const blockId = blocks[at]?.attrs?.blockId;
          if (!blockId) return;
          const copy = JSON.parse(JSON.stringify(blocks[at])) as Block;
          history.current.edits([{ kind: 'edits', undo: [{ type: 'delete', blockId }], redo: [{ type: 'insert', block: copy, at }] }], Date.now());
        });
        setOperations(undefined);
      }}>{t('workspacePages.actions.duplicate')}</Button>
      <Button type="button" onClick={() => {
        void run(current => current.blocks.some(block => block.attrs?.blockId === operations.blockId)
          ? [{ type: 'delete', blockId: operations.blockId }] : []);
        // ノートテイカーの声の特徴（録った PC に置いた数）は、指されなくなったのを録った PC の整理が消す（core/voice/notes-voices.mjs）
        setOperations(undefined);
      }}>{t('workspacePages.actions.delete')}</Button>
      {/* 画像・ファイルのブロックだけの、もう 1 つの削除。ブロックを消し、添付も Plus のごみ箱へ移す（通常の「削除」はブロックだけ。
          複製したブロックは同じ添付を指すので、通常の削除でファイルまで消さない） */}
      {!readOnly && capabilities.attachmentTrash === true && attachmentIdOf(doc.blocks.find(block => block.attrs?.blockId === operations.blockId)) !== undefined
        && <Button type="button" onClick={() => {
          void deleteAttachmentWithUndo({ store, pageId: id, blockId: operations.blockId, notify: options.notify,
            refreshUsage: () => refreshStorageUsage(storage?.client),
            manage: storage ? () => storage.open(storage.client.workspaces?.getState().current ?? '') : undefined });
          setOperations(undefined);
        }}>{t('storage.attachment.delete')}</Button>}
    </Popover>}
    {links && <Popover anchor={links.anchor} role="dialog" label={t('workspacePages.editor.linkDatabase')} className="wp-actions"
      close={() => setLinks(undefined)}>
      {LinkPicker ? <LinkPicker client={client} onSelect={linkDatabase} /> : <>
        {pages.filter(page => page.kind === 'database').map(page => <Button type="button" key={page.id}
          onClick={() => linkDatabase({ databaseId: page.id })}><Icon name="table" />{pageName(page)}</Button>)}
        {!pages.some(page => page.kind === 'database') && <p>{t('workspacePages.editor.noDatabases')}</p>}
      </>}
    </Popover>}
  </div></PageRightPaneFrame>;
}
