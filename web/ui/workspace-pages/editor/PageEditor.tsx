import { t } from '../../../i18n.mjs';
import { openExternalLink, openMailLink, textLinkAction } from '../../../link-open.mjs';
import { Button, Input } from '../../components/Controls';
import { Fragment, useContext, useEffect, useId, useRef, useState, useSyncExternalStore, type ComponentType, type DragEvent, type KeyboardEvent, type ReactNode } from 'react';
import { useStore } from 'zustand';
import { Icon } from '../Icon';
import { isComposingKey, isMac } from '../../../keyboard.mjs';
import { wholeUrl } from '../../../url-detect.mjs';
import { type Block, type Comment, type Edit, type Page, type PageDocument, type Segment, type Selection,
  hiddenReference, isKnownBlock, newId, pageName, paragraph, segments, staleChildPages, textSplice, withText } from '../model';
import type { PagePeer } from '../../data/workspace-http';
import { retryable, textFieldKey, type PagesStore } from '../pages-store';
import type { WorkspaceClient } from '../workspace-client';
import { CommentPopover, CommentsPanel, type CommentTarget } from '../comments/Comments';
import { PageTitleField } from '../PageTitleField';
import { RightPanePortal, RightPaneProvider } from '../right-pane';
import { RowShareRegisterContext } from '../row-share';
import { BackToChat } from '../BackToChat';
import { PageMenu, below, type PageMenuState } from '../tree/PageMenu';
import type { DatabasePageOptions } from '../database/row-route';
import { structureAllowed, usePagesCapabilities } from '../database/capabilities';
import { BlockMenu, blockLabel, makeBlock, type BlockChoice } from './BlockMenu';
import { EditableText, fieldFor, locate, offsets, restore, rewriteField, type TextField, type Highlight, type InputChange } from './EditableText';
import { emptyListItemExit } from './list-exit';
import { createHistory, fit, formatUndo, invert, textChange, type Direction, type Entry, type Op, type TextOp } from './history';
import { PeerAvatars, PeerCarets, ownCursor } from './Presence';
import { Attachment, uploadAttachment } from './Attachments';
import { attachmentIdOf, deleteAttachmentWithUndo } from './delete-attachment';
import type { Notice } from '../delete-page';
import { MarkdownTable } from './MarkdownTable';
import { Notetaker, type NotetakerOwner } from '../notetaker/Notetaker';
import { Popover } from './Popover';
import { showLinkTarget } from './target-highlight';
import { SharedMarkdown } from './SharedMarkdown';
import { isStorageLimit } from '../../../../core/plus/storage.mjs';
import { StorageBanner, StorageFullAttachment } from '../../storage/StorageBanner';
import { TrashBanner } from '../TrashBanner';
import { copyPageLink } from '../page-link';
import { refreshStorageUsage } from '../../storage/usage-store';

export type RowPage = (props: { pageId: string }) => ReactNode;
export type DatabaseTarget = { databaseId: string; viewId?: string };
export type DatabaseBlockProps = {
  client: WorkspaceClient; pageId: string; blockId: string;
  display?: 'inline' | 'linked' | 'full';
  focusTitle?: boolean; onTitleFocused?: () => void;
  onOpenDatabase: (target: DatabaseTarget) => void; renderRowPage: RowPage;
  /** Deletes a row (the page list's delete with the "元に戻す" notice). Absent where the person cannot delete. */
  onDeleteRow?: (rowId: string) => void;
  /** Copies the link of a row's page */
  onCopyRowLink?: (rowId: string) => void;
};
export type DatabasePageProps = DatabasePageOptions & {
  client: WorkspaceClient; databaseId: string; viewId?: string; onBack: () => void; renderRowPage: RowPage;
  listOpener?: ReactNode; onShare?: () => void; onCopyLink?: () => void; onDelete?: () => void; onDeleteRow?: (rowId: string) => void; onCopyRowLink?: (rowId: string) => void; banner?: ReactNode;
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
  trigger?: '/' | '@' | '[[' | 'page'; query?: string; from?: number; to?: number;
  /** The removal of the typed command ("/ペ") the page picker was opened from: a step of Ctrl+Z with the reference */
  removed?: Op[];
};
type TextSelection = { anchor: DOMRect; quote: string; range: Selection; parts: (TextField & { from: number; to: number })[] };
type LinkState = { selection: TextSelection; mark?: { type: string; attrs?: Record<string, string> } };

function lookupBlock(doc: PageDocument, field: TextField) {
  let block = doc.blocks.find(item => item.attrs?.blockId === field.blockId);
  for (const index of field.path) block = block?.content?.[index];
  return block;
}
function segmentParts(doc: PageDocument, field: TextField) {
  const block = lookupBlock(doc, field);
  return block ? segments(block)[field.segment] ?? [] : [];
}
function markInSelection(doc: PageDocument, selection: TextSelection) {
  for (const part of selection.parts) {
    for (const piece of segmentParts(doc, part)) {
      const mark = piece.marks?.find(mark => mark.type === 'link' || mark.type === 'page');
      if (mark) return mark;
    }
  }
}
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
  withoutContract = false, openPlan, readOnlyUntil }: {
  store: PagesStore; doc: PageDocument; options: EditorOptions; open: (path: string[]) => void;
  renderRowPage: RowPage; routeBlock?: string; row?: boolean; listOpener?: ReactNode; onShare?: () => void; onDelete?: (id: string) => void;
  withoutContract?: boolean; openPlan?: () => void; readOnlyUntil?: string;
}) {
  const { id } = doc;
  // The page is read and written through the client bound to the place it is kept in. A page kept on this PC has no comments (Plus's only)
  const keptOn = useStore(store, state => state.keptOn);
  const pendingText = useStore(store, state => state.pendingText[id]);
  const pendingTitle = useStore(store, state => store.client.pageHost ? state.titles[id] : undefined);
  const client = store.screenClient();
  const place = keptOn === 'this-pc' || keptOn === 'server' ? 'pc' : keptOn;
  const canComment = place !== 'pc';
  const switcher = store.client.workspaces;
  const workspace = useSyncExternalStore(switcher?.subscribe ?? noSubscription, () => switcher?.subscribe ? switcher.getState() : undefined);
  // The heading names where the page is kept; in a team's workspace (Plus only) it names the team
  const team = workspace?.items?.find(item => item.id === workspace.current && item.group === 'organization')?.name;
  // Where a notetaker block lives: written next to its voice features so the recording PC's cleanup can check the block still points at them.
  // A team's workspace has no places and is kept on Plus only, so its pages are Plus's (the cleanup never deletes the files of a Plus page)
  const notetakerPlace = keptOn === 'server' ? undefined : place ?? (team ? 'plus' : undefined);
  const notetakerOwner = (block: string): NotetakerOwner | null => notetakerPlace === 'pc' ? { place: notetakerPlace, page: id, block }
    : notetakerPlace === 'plus' ? { place: notetakerPlace, page: id, block, ...(workspace?.current ? { tenant: workspace.current } : {}) } : null;
  // A live page tells whether this person may edit it (a page shared read-only to them receives others' edits only)
  const access = useStore(store, state => state.live[id]);
  const trash = useStore(store, state => state.trashed[id]);
  const host = client.pageHost;
  const frozen = host?.offline || host?.blocked;
  const keepSpacing = frozen && access !== 'read' && !trash;
  const readOnly = client.readOnly || access === 'read' || Boolean(trash);
  const capabilities = usePagesCapabilities(client);
  const pages = useStore(store, state => state.pages);
  const treeReady = useStore(store, state => state.treeReady);
  const treeError = useStore(store, state => state.treeError);
  // 移動・削除で親の本文と食い違った子ページのブロックは描かず、次の保存で本文から外す（ページ自体は消さない）
  const stale = staleChildPages(doc, pages, { ready: treeReady && !treeError, pc: place === 'pc' });
  const [pageMenu, setPageMenu] = useState<PageMenuState | null>(null);
  const pending = useStore(store, state => Boolean(state.pending[id] || state.creatingUnder[id]));
  const sync = useStore(store, state => state.sync[id]);
  const error = useStore(store, state => state.errors[id] ?? state.errors[state.creatingUnder[id] ?? '']);
  const canRetry = useStore(store, state => retryable(state, id, state.creatingUnder[id]));
  const titleFocus = useStore(store, state => state.focusTitle === id);
  const focusedTitleId = useStore(store, state => state.focusTitle);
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
  // blocks whose delete was sent: a second press before the save returns must not delete the same block twice
  const leaving = useRef(new Set<string>());
  const [menu, setMenu] = useState<Menu>();
  const [selected, setSelected] = useState<TextSelection>();
  const [comment, setComment] = useState<CommentTarget>();
  const [panel, showPanel] = useState(false);
  const [panelThread, setPanelThread] = useState<string>();
  const [commentExcerpts, setCommentExcerpts] = useState<ReadonlyMap<string, string>>(new Map());
  const [operations, setOperations] = useState<{ anchor: HTMLElement; blockId: string }>();
  const [links, setLinks] = useState<{ anchor: HTMLElement | DOMRect; before?: string; replace?: string }>();
  const [linkEdit, setLinkEdit] = useState<LinkState>();
  const [turnInto, setTurnInto] = useState<{ anchor: DOMRect; opener: HTMLElement; blockId: string; focus: boolean }>();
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
  const home = store.client.pageHost?.name ?? (team ? options.workspaceName ?? team : undefined);
  const crumbs = [
    ...(home ? [{ id: '', label: home, icon: store.client.pageHost ? <Icon name="monitor" /> : null }] : []),
    ...lineage.map(page => ({ id: page.id, label: pageName(page), icon: <Icon name={page.kind === 'database' ? 'table' : 'page'} /> })),
    { id, label: pageName(doc), icon: <Icon name={doc.kind === 'database' ? 'table' : 'page'} /> },
  ];
  const compactCrumbs = !expandCrumbs && crumbs.length > 5
    ? [crumbs[0], { id: 'more', label: '…', icon: null }, ...crumbs.slice(-2)] : crumbs;

  async function copyLinkOf(pageId: string) {
    const copied = await copyPageLink(pageId, place === 'pc' ? undefined : workspace?.current, store.client.pageHost?.id);
    options.notify?.(copied ? t('chat.message.linkCopied') : t('timeline.code.copyFailed'));
    return copied;
  }
  function copyLink() {
    return copyLinkOf(id);
  }
  // A row of an embedded database is a page kept in this page's place
  const copyRowLink = copyLinkOf;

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
    let entry: Entry | undefined;
    // history folded this edit into the run before it: that run's undo (where it started) is not this attempt's to replace
    let folded = false;
    return (current: PageDocument, edits: Edit[]) => {
      if (!edits.length) return;
      const undo = invert(current.blocks, edits);
      const ops: Op[] = undo ? [...before, { kind: 'edits', undo, redo: edits }] : before;
      if (!ops.length) return;
      // when a save conflicted and was retried, keep the content of the attempt that actually succeeded (so undo does not put the old text back)
      if (!entry) {
        entry = history.current.edits(ops, Date.now(), key);
        folded = entry.ops !== ops;
      } else if (folded) {
        // only the redo this attempt added: the run's first undo stays (it is where Ctrl+Z goes back to)
        const tried = ops.at(-1);
        if (entry.ops[0]?.kind === 'edits' && tried?.kind === 'edits') entry.ops = [{ ...entry.ops[0], redo: tried.redo }];
      } else entry.ops = ops;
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
    // the field the caret is in keeps it where it is (focusing it again would put the caret back at the start)
    if (anchor instanceof HTMLElement && !anchor.contains(document.activeElement)) anchor.focus({ preventScroll: true });
  }

  // how many saves of this field's text are still out: keep the draft (the typed characters) until all of them return
  const [writing, setWriting] = useState<Record<string, number>>({});
  function write(field: TextField, value: string) {
    const key = textFieldKey(field);
    setWriting(state => ({ ...state, [key]: (state[key] ?? 0) + 1 }));
    return store.writeText(id, field, value).finally(() => setWriting(state => {
      const count = (state[key] ?? 1) - 1;
      const next = { ...state };
      if (count > 0) next[key] = count;
      else delete next[key];
      return next;
    }));
  }

  function onText(field: TextField, value: string, base?: string, change?: InputChange) {
    if (change && !replaying.current) history.current.text(field, change.before, value, Date.now(), change.solo);
    const pasted = change?.pasted;
    // co-editing: the typing is merged with edits that arrived meanwhile, and the field shows the result
    const merged = store.typeText(id, field, value, base);
    if (merged === undefined) void write(field, value);
    // a Markdown mark typed is turned into the block / format it stands for (one step of Ctrl+Z); a replayed text is left as it is
    if (!replaying.current && !pasted && (markdownShortcut(field, value) || inlineMarkdown(field, value))) {
      setMenu(undefined);
      return merged;
    }
    // the menus follow what is typed; a pasted text (an address with a `/` in it) never opens one
    if (pasted) setMenu(undefined);
    else followCommand(field, value, change && textSplice(change.before, value));
    return merged;
  }

  /** A pasted address is a link to itself */
  function linkText(field: TextField, at: number, length: number, href: string) {
    if (readOnly) return;
    void store.edit(id, () => [{ blockId: field.blockId, path: field.path, segment: field.segment,
      type: 'format', at, length, mark: 'link', attrs: { href } }]);
  }

  /** Replaces the block `block` (which has the typed text `typed`) by `replacement`, as one step of Ctrl+Z / Ctrl+Shift+Z */
  function replaceBlockType(block: Block, replacement: Block, original: Block = block, after?: Block) {
    const blockId = block.attrs?.blockId;
    const index = doc.blocks.findIndex(item => item.attrs?.blockId === blockId);
    if (index < 0 || !blockId) return;
    // a block with no text of its own (a divider) is followed by an empty paragraph to go on in: it is part of the same step
    const next = after?.attrs?.blockId;
    const redo: Edit[] = [{ type: 'delete', blockId }, { type: 'insert', block: replacement, at: index }, ...(after ? [{ type: 'insert' as const, block: after, at: index + 1 }] : [])];
    const undo: Edit[] = [...(next ? [{ type: 'delete' as const, blockId: next }] : []), { type: 'delete', blockId }, { type: 'insert', block: original, at: index }];
    history.current.edits([{ kind: 'edits', undo, redo, ...(next ? { keepIfWritten: [next] } : {}) }], Date.now());
    setFocusBlock(next ?? blockId);
    void store.edit(id, () => redo);
  }

  function markdownShortcut(field: TextField, value: string) {
    if (field.path.length || field.element.closest('pre')) return false;
    const block = doc.blocks.find(item => item.attrs?.blockId === field.blockId);
    if (!block?.attrs?.blockId || !['paragraph', 'heading'].includes(block.type)) return false;
    // the input is one line of a paragraph: converting a line of a multi-line paragraph loses the other lines' text
    if (segments(block).length !== 1) return false;
    const text = value.replace(/\u00a0/g, ' ');
    const marker = /^(###|##|#|[-*+]|1\.|\[\]|"|>) $/u.exec(text)?.[1];
    let type = '';
    let attrs: Block['attrs'] = {};
    let content: Block[] = [];
    if (marker === '#') { type = 'heading'; attrs = { level: 1 }; }
    else if (marker === '##') { type = 'heading'; attrs = { level: 2 }; }
    else if (marker === '###') { type = 'heading'; attrs = { level: 3 }; }
    else if (marker && ['-', '*', '+'].includes(marker)) { type = 'bulletList'; content = [{ type: 'listItem', content: [paragraph()] }]; }
    else if (marker === '1.') { type = 'orderedList'; content = [{ type: 'listItem', content: [paragraph()] }]; }
    else if (marker === '[]') { type = 'checklistItem'; attrs = { checked: false }; }
    else if (marker) { type = 'blockquote'; content = [paragraph()]; }
    else if (text === '```') type = 'codeBlock';
    else if (text === '---') type = 'horizontalRule';
    if (!type) return false;
    const rule = type === 'horizontalRule';
    replaceBlockType(block, { ...block, type, attrs: { ...block.attrs, ...attrs }, content }, { ...block, content: paragraph(value).content },
      rule ? { ...paragraph(), attrs: { blockId: newId() } } : undefined);
    return true;
  }

  function inlineMarkdown(field: TextField, value: string) {
    const caret = window.getSelection();
    if (!caret?.rangeCount || !caret.isCollapsed || !field.element.contains(caret.focusNode)) return false;
    const { from: end } = offsets(field.element, caret.getRangeAt(0));
    if (end !== value.length) return false;
    let match = /\*\*([^*\n]+)\*\*$/u.exec(value);
    let mark = 'bold';
    let inner = match?.[1];
    if (!match) { match = /`([^`\n]+)`$/u.exec(value); mark = 'code'; inner = match?.[1]; }
    if (!match) { match = /(?:^|[^*])\*([^*\s][^*\n]*)\*$/u.exec(value); mark = 'italic'; inner = match?.[1]; }
    if (!match || inner === undefined) return false;
    const start = end - match[0].length + (mark === 'italic' && match[0].length !== inner.length + 2 ? 1 : 0);
    const plain = value.slice(0, start) + inner + value.slice(end);
    const typed = textChange(field, value, plain);
    const target = { blockId: field.blockId, path: field.path, segment: field.segment };
    const format = (attrs: Record<string, string> | null): Edit => ({ ...target, type: 'format', at: start, length: inner.length, mark, attrs });
    // the typed marks and the format are one step: Ctrl+Z gives back what was typed, Ctrl+Shift+Z turns it into the format again
    if (typed) history.current.edits([typed, { kind: 'edits', undo: [format(null)], redo: [format({})] }], Date.now());
    field.element.textContent = plain;
    void write(field, plain).then(() => store.edit(id, () => [format({})]));
    requestAnimationFrame(() => restore(field.element, start + inner.length));
    return true;
  }

  // Whether the typing went on at the end of the search text: judged by where the caret was just before the input, not
  // by the position the whole-string diff gives (when the typed letter repeats what follows, the diff puts it after it).
  const typedAtEnd = (typed: { remove: number; insert: string } | undefined, to: number, end: number | undefined) =>
    !typed || (end !== undefined && to - typed.insert.length + typed.remove === end);

  function followCommand(field: TextField, value: string, typed?: { at: number; remove: number; insert: string }) {
    const caret = window.getSelection();
    if (replaying.current || field.element.closest('pre') || !caret?.rangeCount || !field.element.contains(caret.focusNode) || !caret.isCollapsed) {
      setMenu(undefined);
      return;
    }
    const range = caret.getRangeAt(0);
    const { from: to } = offsets(field.element, range);
    const before = value.slice(0, to);
    // the page picker opened from "ページへのリンク": what is typed after where it opened narrows the list (Backspace past it, or a new line, closes it)
    if (menu?.trigger === 'page' && menu.from !== undefined && menu.field?.blockId === field.blockId) {
      const query = before.slice(menu.from);
      // the typing goes on at the end of the search text: an edit anywhere else (the caret moved into the text before it) closes the list,
      // so that choosing a page replaces only what was typed for the search
      const atEnd = typedAtEnd(typed, to, menu.to);
      if (to < menu.from || !atEnd || query.includes('\n')) setMenu(undefined);
      else setMenu({ ...menu, query, to });
      return;
    }
    const brackets = /\[\[([^\]\n]*)$/u.exec(before);
    const command = /([/@])([^/@\s]*)$/u.exec(before);
    // a `/` opens the block menu only at the start of a line or after a space (not inside `https://…/docs`)
    const inWord = !brackets && command?.[1] === '/' && command.index > 0 && !/\s/u.test(before[command.index - 1]);
    const trigger = brackets ? '[[' as const : command?.[1] as '/' | '@' | undefined;
    const query = brackets ? brackets[1] : command?.[2];
    if (!trigger || query === undefined || inWord || (trigger === '@' && !pages.length && !options.mentionNames?.length)) {
      setMenu(undefined);
      return;
    }
    // the same suggestion is open for the same field: extend the search only while the typed text follows its end, and close it if the cursor moved into the earlier text
    if (menu?.trigger === trigger && menu.field?.blockId === field.blockId && menu.field.segment === field.segment
      && menu.field.path.join('.') === field.path.join('.') && menu.to !== undefined) {
      const atEnd = typedAtEnd(typed, to, menu.to);
      if (!atEnd) {
        setMenu(undefined);
        return;
      }
    }
    setSelected(undefined);
    setMenu({ anchor: field.element, field, trigger, query,
      from: to - query.length - trigger.length, to });
  }

  function after(blockId: string) {
    const index = doc.blocks.findIndex(block => block.attrs?.blockId === blockId);
    return doc.blocks[index + 1]?.attrs?.blockId;
  }

  function choose(choice: BlockChoice, level?: number) {
    if (!menu) return;
    const { anchor, field, from = 0, to = 0 } = menu;
    let before = menu.before;
    let replace: string | undefined;
    // what the field shows when the command is chosen (the page held here may not have the last typed characters yet)
    let typed: string | undefined;
    // the command's text ("/h") taken out of the field: a step of Ctrl+Z, together with the block it makes when that is added here
    const removed: Op[] = [];
    if (field) {
      const value = field.element.textContent ?? '';
      typed = value;
      const next = value.slice(0, from) + value.slice(to);
      const active = doc.blocks.find(block => block.attrs?.blockId === field.blockId);
      if (!next && active?.type === 'paragraph' && segments(active).length === 1
        // a child page only opens and a page link goes where the caret was, so neither replaces the empty paragraph; a database turns it into the table in place
        && !['childPage', 'pageLink'].includes(choice)) replace = field.blockId;
      else {
        rewriteField(field.element, next);
        void write(field, next);
        const change = textChange(field, value, next);
        if (change) removed.push(change);
      }
      before = after(field.blockId);
    }
    setMenu(undefined);
    // the page picker: the command's text is gone already, so the reference goes where it was; the removal is a step with it (insertPageReference)
    if (choice === 'pageLink') {
      if (field) {
        setMenu({ anchor, field, trigger: 'page', query: '', from, to: from, removed });
        restore(field.element, from);
      }
      return;
    }
    const direct = !['childPage', 'databaseView', 'linked', 'image', 'file'].includes(choice);
    if (removed.length && !direct && choice !== 'databaseView') history.current.edits(removed, Date.now());
    if (choice === 'childPage') {
      const child = store.create(id, false, false, before);
      open([child.id]);
    } else if (choice === 'databaseView') {
      // The line goes back as it was typed ("/データベース"), also when the save of what was just typed has not come back yet
      const current = replace ? doc.blocks.find(block => block.attrs?.blockId === replace) : undefined;
      const replaced = current && typed !== undefined ? withText(current, typed) : current;
      const found = doc.blocks.findIndex(block => block.attrs?.blockId === (replaced ? replace : before));
      const at = found < 0 ? doc.blocks.length : found;
      const created = store.create(id, true, true, before);
      if (replace) void store.edit(id, () => [{ type: 'delete', blockId: replace }]);
      // Ctrl+Z takes the table out and puts the line back as it was. The database itself stays (hidden, as when its block is deleted),
      // so Ctrl+Shift+Z brings the same table back
      const shown: Block = { type: 'databaseView', attrs: { blockId: created.blockId, databaseId: created.id, viewId: created.blockId, display: 'inline' } };
      history.current.edits([...removed, { kind: 'edits',
        undo: [{ type: 'delete', blockId: created.blockId }, ...(replaced ? [{ type: 'insert' as const, block: replaced, at }] : [])],
        redo: [{ type: 'insert', block: shown, at }, ...(replace ? [{ type: 'delete' as const, blockId: replace }] : [])] }], Date.now());
    } else if (choice === 'linked') {
      setLinks({ anchor, before, replace });
    } else if (choice === 'image' || choice === 'file') {
      uploadTarget.current = { choice, before, replace };
      if (upload.current) {
        upload.current.accept = choice === 'image' ? 'image/*' : '';
        upload.current.click();
      }
    } else addBlock(makeBlock(choice, level), before, replace, removed);
  }

  /** The chosen page goes into the text as a reference (the page's name carrying a `page` mark). One step of Ctrl+Z, with the typed command's removal. */
  function insertPageReference(pageId: string) {
    const field = menu?.field;
    if (!field || menu?.from === undefined || menu.to === undefined) return;
    const target = pages.find(page => page.id === pageId);
    if (!target) return;
    const title = pageName(target);
    const value = field.element.textContent ?? '';
    const at = menu.from;
    const next = value.slice(0, at) + title + ' ' + value.slice(menu.to);
    rewriteField(field.element, next);
    const markEdit: Edit = { blockId: field.blockId, path: field.path, segment: field.segment,
      type: 'format', at, length: title.length, mark: 'page', attrs: { pageId } };
    void write(field, next).then(() => store.edit(id, () => [markEdit]));
    const change = textChange(field, value, next);
    if (change) history.current.edits([...(menu.removed ?? []), change, { kind: 'edits', undo: [], redo: [markEdit] }], Date.now());
    closeMenu();
    restore(field.element, at + title.length + 1);
  }

  /** The link window's result: a link / page mark over the selection (or off it). Ctrl+Z puts back the mark the text had before. */
  function formatSelection(selection: TextSelection, mark: string, attrs: Record<string, string> | null, before = linkEdit?.mark) {
    const redo: Edit[] = selection.parts.map(({ blockId, path, segment, from, to }) => ({
      type: 'format' as const, blockId, path, segment, at: from, length: to - from, mark, attrs,
    }));
    const undo: Edit[] = selection.parts.flatMap(({ blockId, path, segment, from, to }) => [
      ...(['link', 'page'] as const).map(name => ({ type: 'format' as const, blockId, path, segment, at: from, length: to - from, mark: name, attrs: null })),
      ...(before ? [{ type: 'format' as const, blockId, path, segment, at: from, length: to - from, mark: before.type, attrs: before.attrs ?? {} }] : []),
    ]);
    history.current.edits([{ kind: 'edits', undo, redo }], Date.now());
    void store.edit(id, () => redo);
  }

  function placeOf(page: Page) {
    const parent = page.parentId ? pages.find(item => item.id === page.parentId) : undefined;
    const path = [home, parent && pageName(parent)].filter(Boolean).join(' / ');
    return path ? <small className="wp-pick-where">{path}</small> : null;
  }

  function openLinkEditor(selection = editor.current ? selectedText(editor.current) : undefined) {
    if (!selection) return;
    setLinkEdit({ selection, mark: markInSelection(doc, selection) });
    setSelected(undefined);
  }

  // while the link window is open the text it is about keeps the selection's look, though the focus is in the window's box
  // (a field that is drawn again takes its text nodes, and the ranges on them, away: they are made again with the page)
  useEffect(() => linkEdit && showLinkTarget(linkEdit.selection.parts), [linkEdit, doc]);

  /** Closes the link window and gives the keyboard back to the text it was opened from. */
  function closeLinkEditor() {
    const element = linkEdit?.selection.parts[0]?.element;
    setLinkEdit(undefined);
    if (element?.isConnected) element.focus({ preventScroll: true });
  }


  function mention(name: string) {
    const field = menu?.field;
    if (!field || menu.from === undefined || menu.to === undefined) return;
    const value = field.element.textContent ?? '';
    const text = '@' + name;
    const next = value.slice(0, menu.from) + text + ' ' + value.slice(menu.to);
    const at = menu.from;
    rewriteField(field.element, next);
    void write(field, next);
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
    if (leaving.current.has(field.blockId)) return true;
    const index = doc.blocks.findIndex(item => item.attrs?.blockId === field.blockId);
    if (index < 0) return false;
    const change = emptyListItemExit(block, field.path, index);
    if (!change) return false;
    leaving.current.add(field.blockId);
    setFocusBlock(change.focusBlock);
    // the lock is for the save in flight only: once it returns the block may come back (Ctrl+Z) and be left again
    void run(() => change.edits).finally(() => leaving.current.delete(field.blockId));
    return true;
  }

  function removeEmptyParagraph(field: TextField, block: Block) {
    if (leaving.current.has(field.blockId)) return true;
    const index = doc.blocks.findIndex(item => item.attrs?.blockId === field.blockId);
    // one empty line alone must not delete the whole paragraph (including the text of lines after the break): only when no line has text
    if (block.type !== 'paragraph' || index < 0 || segments(block).some(parts => parts.some(part => part.text))) return false;
    const previous = doc.blocks.slice(0, index).reverse().find(item =>
      item.attrs?.blockId && focusableTextTypes.has(item.type) && !stale.has(item.attrs.blockId));
    const previousId = previous?.attrs?.blockId;
    if (!previousId) return false;
    leaving.current.add(field.blockId);
    setFocusBlock(previousId);
    void run(() => [{ type: 'delete', blockId: field.blockId }]).finally(() => leaving.current.delete(field.blockId));
    return true;
  }

  function textKey(event: KeyboardEvent, field: TextField) {
    // Ctrl+K with text selected is the link window; with nothing selected it is not ours (the page search window opens)
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'k') {
      const selection = editor.current && selectedText(editor.current);
      if (selection) { event.preventDefault(); openLinkEditor(selection); }
      return;
    }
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
    rewriteField(field.element, prefix);
    void write(field, prefix);
    const split = textChange(field, value, prefix);
    const next = type === 'checklistItem' ? { ...paragraph(suffix), type, attrs: { checked: false } }
      : (type === 'bulletList' || type === 'orderedList') && prefix
        ? { type, attrs: type === 'orderedList' ? { start: (block?.attrs?.start ?? 1) + (block?.content?.length ?? 1) } : undefined,
            content: [{ type: 'listItem', content: [paragraph(suffix)] }] } : paragraph(suffix);
    addBlock(next, after(field.blockId), undefined, split ? [split] : []);
  }

  // 「種類を変える」: 文字のブロック（段落・見出し・チェック）を、別の文字のブロックに置き換える。文字の中身（太字・リンクなど）は引き継ぐ
  const turnChoices: [BlockChoice, number | undefined, string][] = [
    ['paragraph', undefined, t('workspacePages.properties.text')],
    ['heading', 1, t('workspacePages.editor.heading1')], ['heading', 2, t('workspacePages.editor.heading2')], ['heading', 3, t('workspacePages.editor.heading3')],
    ['bulletList', undefined, t('workspacePages.editor.bulletList')], ['orderedList', undefined, t('workspacePages.editor.numberedList')],
    ['checklistItem', undefined, t('workspacePages.editor.checklist')], ['blockquote', undefined, t('workspacePages.editor.quote')],
  ];
  const operatedBlock = doc.blocks.find(block => block.attrs?.blockId === operations?.blockId);
  const turnable = !readOnly && Boolean(operations) && ['paragraph', 'heading', 'checklistItem'].includes(operatedBlock?.type ?? '');

  /** The small window of kinds; the keyboard goes into it only when it was opened by the keyboard (→ or Enter), not by the pointer resting on the row */
  function openTurnInto(opener: HTMLElement, blockId: string, focus: boolean) {
    const rect = opener.getBoundingClientRect();
    setTurnInto(current => current?.blockId === blockId && current.focus === focus ? current
      : { anchor: new DOMRect(rect.right + 4, rect.top - 8, 0, rect.height), opener, blockId, focus });
  }

  function turnBlock(blockId: string, choice: BlockChoice, level?: number) {
    const block = doc.blocks.find(item => item.attrs?.blockId === blockId);
    if (!block) return;
    const text = block.content ?? [];
    const attrs = choice === 'heading' ? { level: level ?? 2 } : choice === 'checklistItem' ? { checked: false } : {};
    const content: Block[] = choice === 'bulletList' || choice === 'orderedList' ? [{ type: 'listItem', content: [{ type: 'paragraph', content: text }] }]
      : choice === 'blockquote' ? [{ type: 'paragraph', content: text }] : text;
    const { level: _level, checked: _checked, ...kept } = block.attrs ?? {};
    // one step of Ctrl+Z / Ctrl+Shift+Z, like a Markdown mark turned into a block
    replaceBlockType(block, { type: choice, attrs: { ...kept, ...attrs }, content }, block);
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
      // others' edits or later changes moved it: the nearest place the same text is, with the same characters on both sides
      const same = (index: number) => (index ? text[index - 1] : '') === op.left
        && (index + expected.length < text.length ? text[index + expected.length] : '') === op.right;
      const found = [text.lastIndexOf(expected, op.at), text.indexOf(expected, op.at)].filter(index => index >= 0 && same(index));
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
      void store.edit(id, current => {
        // do not delete an empty paragraph a co-editor wrote into (undeleting a divider must not delete what another person added)
        const kept = direction === 'undo' ? (op.keepIfWritten ?? []).filter(blockId => {
          const block = current.blocks.find(item => item.attrs?.blockId === blockId);
          return block && segments(block).some(segment => segment.some(part => part.text));
        }) : [];
        // a kept paragraph is not deleted (a co-editor wrote into it); the history itself is left as it is
        const keptOut = kept.length ? edits.filter(edit => !(edit.type === 'delete' && kept.includes(edit.blockId))) : edits;
        // redo: the paragraph kept last time is still there, so this round's insert of it would make a second one
        // (the history is not rewritten: if the paragraph is gone by now, the insert is needed)
        const use = direction === 'redo' && op.keepIfWritten?.length
          ? keptOut.filter(edit => !(edit.type === 'insert' && op.keepIfWritten!.includes(edit.block.attrs?.blockId ?? '')
            && current.blocks.some(block => block.attrs?.blockId === edit.block.attrs?.blockId)))
          : keptOut;
        fitted = fit(current.blocks, use);
        return fitted;
      });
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
    // 作った直後のデータベースの名前のように、まだ何も打っていない欄はブラウザーに戻すものが無いので、ページの取り消しへ渡す
    const control = target.closest('input, textarea, select, [contenteditable]');
    if (!field && control && !control.closest('[data-wp-undo-page]')) return;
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
      // Only unqualified page links inherit this editor's PC.
      if (action.route.area === 'pages' && action.route.path.length && action.route.path[0] !== 'host') open(action.route.path);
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
        const key = textFieldKey({ blockId, path, segment });
        const draft = pendingText?.[key];
        const leaf = cursor.leaf;
        if (parts.length) cursor.leaf++;
        const focus = focusBlock === blockId && !cursor.focused;
        cursor.focused = true;
        return <Fragment key={segment}>{segment > 0 && <br />}
          <EditableText target={{ blockId, path, segment }} leaf={leaf} parts={draft ? [{ type: 'text', text: draft.value }] : parts} focus={focus}
            label={blockLabel(type, attrs.level)} placeholder={placeholder} multiline={type === 'codeBlock' || type === 'mermaid'} readOnly={readOnly} live={Boolean(access)} saving={(writing[key] ?? 0) > 0}
            highlights={highlights(blockId, leaf, parts.reduce((length, part) => length + (part.text?.length ?? 0), 0))}
            menuId={menu?.field?.blockId === blockId && menu.field.segment === segment && menu.field.path.join('.') === path.join('.') ? menuId : undefined}
            onValue={onText} onKey={textKey} onThread={openThread} onPage={pageId => open([pageId])} onLink={openLink} onUrl={linkText} />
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
      case 'markdownTable': {
        const draft = host?.keep?.restored.find(item => item.kind === 'page' && item.id === id && item.table === blockId);
        const key = blockId + ':table';
        return <MarkdownTable attrs={draft?.kind === 'page' ? { ...attrs, ...JSON.parse(draft.value) } : attrs}
          frozen={keepSpacing} write={readOnly ? undefined : patch => void store.writeTable(id, blockId, patch,
            () => run(() => [{ type: 'attributes', blockId, attributes: patch }], key, key))} />;
      }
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
            focusTitle={focusedTitleId === attrs.databaseId} onTitleFocused={() => store.setState({ focusTitle: undefined })}
            onOpenDatabase={({ databaseId, viewId }) => open(viewId ? [databaseId, viewId] : [databaseId])}
            renderRowPage={renderRowPage} onDeleteRow={onDelete} onCopyRowLink={copyRowLink} />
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
      onDrop={event => dropAt(event, before)} />;
  }

  const quota = sync?.quota && quotaLabels[sync.quota.kind];
  const status = host?.blocked ? t('workspacePages.pages.saveFailed')
    : host?.offline && (pending || sync?.dirty) ? t('workspacePages.pages.saveOnReconnect')
    : readOnlyUntil !== undefined ? readOnlyUntil
    : sync?.status === 'quota-exceeded' ? (quota ? t('workspacePages.editor.namedQuotaExceeded', { quota }) : t('workspacePages.editor.quotaExceeded'))
    : pending || sync?.dirty ? t('workspacePages.actions.pending') : t('workspacePages.editor.saved');
  const LinkPicker = options.DatabaseLinkPicker;
  return <PageRightPaneFrame row={row}><div className={trash ? 'wp-editor in-trash' : 'wp-editor'}>
    {!row && <header className="wp-top">
      {listOpener}
      <nav className={store.client.pageHost ? 'wp-crumbs wp-host-crumbs' : 'wp-crumbs'} aria-label={t('workspacePages.pages.breadcrumb')}>
        {compactCrumbs.map((crumb, index) => <Fragment key={crumb.id || 'home'}>
          {index > 0 && <span className="wp-crumb-sep" aria-hidden="true">/</span>}
          {crumb.id === 'more'
            ? <Button type="button" className="wp-crumb wp-crumb-more" aria-label={t('workspacePages.pages.showFullPath')} onClick={() => setExpandCrumbs(true)}>…</Button>
            : index === compactCrumbs.length - 1
              ? <span className="wp-crumb" aria-current="page">{crumb.icon}{crumb.label}</span>
              : crumb.id
                ? <Button type="button" className="wp-crumb" onClick={() => open([crumb.id])}>{crumb.icon}{crumb.label}</Button>
                : <span className="wp-crumb wp-crumb-home">{crumb.icon}{store.client.pageHost ? <span>{crumb.label}
                  {host?.offline && <small className="wp-offline">{t('workspacePages.pages.offline')}</small>}</span> : crumb.label}</span>}
        </Fragment>)}
      </nav>
      <BackToChat />
      {onShare && <Button type="button" className="btn" onClick={onShare}>{t('workspacePages.sharing.title')}</Button>}
      {(onDelete || onShare || frozen) && <Button type="button" className="wp-icon-button" aria-haspopup="menu" aria-expanded={Boolean(pageMenu)}
        aria-label={t('workspacePages.pages.pageActions')}
        onClick={event => setPageMenu({ anchor: below(event.currentTarget), opener: event.currentTarget })}><Icon name="more" /></Button>}
      {canComment && <Button ref={commentsButton} type="button" className="wp-icon-button" aria-label={t('workspacePages.comments.title')} aria-expanded={panel} aria-pressed={panel}
        onClick={() => showPanel(!panel)}><Icon name="comment" /></Button>}
    </header>}
    {pageMenu && <PageMenu state={pageMenu} onClose={() => setPageMenu(null)}
      onRename={readOnly ? undefined : () => store.setState({ focusTitle: id })}
      onCopyLink={copyLink}
      onDelete={onDelete && (() => onDelete(id))} />}

    {!row && storage && <StorageBanner client={storage.client} openStorage={storage.open} />}
    {trash && !frozen && <TrashBanner store={store} deletion={trash} open={open} notify={options.notify} />}
    {withoutContract && <div className="wp-contract-blocked">
      <h2>{t('workspacePages.move.noContractTitle')}</h2>
      <div className="wp-contract-actions">
        {openPlan && <Button type="button" className="btn" onClick={openPlan}>{t('settings.plus.getPlus')}</Button>}
      </div>
    </div>}
    <div className="wp-scroll" hidden={withoutContract}>
      <article className="wp-document">
        {!row && <>
          <PageTitleField readOnly={readOnly} inputRef={pageTitle}
            label={doc.kind === 'database' ? t('workspacePages.database.name') : t('workspacePages.editor.pageTitle')}
            placeholder={pageName({ ...doc, title: '' })} value={pendingTitle ?? doc.title}
            onDraft={text => store.draftTitle(id, text)} onCommit={next => store.rename(id, next)}
            onEnter={() => {
              if (editor.current && doc.blocks.length) {
                const field = elements(editor.current, element => element.isContentEditable || element.classList.contains('wp-page-link')).next().value;
                field?.focus();
              }
              else addBlock(paragraph());
            }} />
          {readOnly && !frozen ? <div className="wp-meta">{t('app.frame.readOnlyPage')}<PeerAvatars peers={peers} /></div> :
            <div className="wp-meta"><span className="wp-avatar" aria-hidden="true">{[...author].slice(0, 2).join('')}</span>
              <span>{author}</span><span aria-hidden="true">·</span><span role="status">{status}</span><PeerAvatars peers={peers} /></div>}
        </>}
        {error && <p role="alert" className="wp-error">{error} {canRetry && !frozen && <Button type="button" onClick={() => store.retry(id)}>{t('workspacePages.actions.retry')}</Button>}</p>}
        <div ref={editor} className="wp-blocks" aria-label={t('workspacePages.editor.pageBody')} onKeyDown={bodyKey}
          onBlur={event => { if (event.target === menu?.field?.element) setMenu(undefined); }}>
          {doc.blocks.map(block => {
            const blockId = block.attrs?.blockId;
            if (!blockId || stale.has(blockId)) return null;
            const threads = comments.filter(thread => !thread.threadId && !thread.resolvedAt && thread.blockId === blockId);
            return <Fragment key={blockId}>{keepSpacing ? <div className="wp-block-gap" /> : !readOnly && insertGap(blockId)}
              <div ref={node => { if (node) blockNodes.current.set(blockId, node); else blockNodes.current.delete(blockId); }}
                className="wp-block" data-wp-block={blockId} data-grabbed={source === blockId || undefined}
                onDragOver={readOnly ? undefined : event => dragOver(event, dropBefore(blockId, event))}
                onDrop={readOnly ? undefined : event => dropAt(event, dropBefore(blockId, event))}>
                {!readOnly && isKnownBlock(block.type) && <Button type="button" className="wp-block-add" aria-label={t('workspacePages.editor.addBlock')}
                  onClick={() => {
                    const insertion = addBlock(paragraph(), after(blockId));
                    // the new block is drawn a frame or two later: wait for its text field, then type the "/" that opens the menu
                    const slash = (frames: number) => requestAnimationFrame(() => {
                      const field = editor.current && elements(editor.current, element => element.closest('[data-wp-block]')?.getAttribute('data-wp-block') === insertion.blockId && element.dataset.wpLeaf !== undefined).next().value;
                      if (field) { field.focus(); document.execCommand('insertText', false, '/'); }
                      else if (frames > 0) slash(frames - 1);
                    });
                    slash(20);
                  }}><Icon name="plus" /></Button>}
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
          {keepSpacing && <><div className="wp-block-gap" /><div className="wp-icon-button" /></>}
          <PeerCarets root={editor} peers={peers} version={doc.blocks} />
        </div>
        <Input hidden disabled={frozen} ref={upload} type="file" onChange={event => {
          const file = event.target.files?.[0];
          const place = uploadTarget.current;
          event.target.value = '';
          if (frozen || !file || !place) return;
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
    {!frozen && <>
    {menu && menu.trigger !== '[[' && menu.trigger !== 'page' && !(menu.trigger === '@' && pages.length > 0) && <BlockMenu key={menu.field ? menu.trigger + (menu.query ?? '') : 'insert'} id={menuId}
      anchor={menu.anchor} query={menu.query ?? ''} choose={choose} close={closeMenu} allowed={capabilities.blocks}
      hidden={[...(structureAllowed(capabilities) ? [] : ['childPage', 'databaseView']), ...(menu.field ? [] : ['pageLink'])]}
      manual={!menu.field} mention={mention} mentionNames={menu.trigger === '@' ? options.mentionNames : undefined} />}
    {selected && !menu && !comment && <Popover anchor={selected.anchor} role="toolbar" label={t('workspacePages.editor.formatting')} above
      className="wp-format" close={() => setSelected(undefined)}>
      <Button type="button" aria-label={t('workspacePages.editor.bold')} onPointerDown={event => event.preventDefault()} onClick={() => format('bold')}><strong>B</strong></Button>
      <Button type="button" aria-label={t('workspacePages.editor.italic')} onPointerDown={event => event.preventDefault()} onClick={() => format('italic')}><em>I</em></Button>
      <Button type="button" aria-label={t('workspacePages.editor.underline')} onPointerDown={event => event.preventDefault()} onClick={() => format('underline')}><u>U</u></Button>
      <Button type="button" aria-label={t('workspacePages.editor.inlineCode')} onPointerDown={event => event.preventDefault()} onClick={() => format('code')}><Icon name="code" /></Button>
      <Button type="button" aria-label={t('workspacePages.editor.link')} title="Ctrl+K" onPointerDown={event => event.preventDefault()}
        onClick={() => openLinkEditor(selected)}><Icon name="link" />{t('workspacePages.editor.link')}</Button>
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
    {operations && <Popover anchor={operations.anchor} role="dialog" label={t('workspacePages.editor.blockActions')} className="wp-actions wp-block-ops"
      close={() => { operations.anchor.focus(); setOperations(undefined); }}>
      {turnable && <Button type="button" autoFocus aria-haspopup="menu" aria-expanded={Boolean(turnInto)}
        onPointerEnter={event => openTurnInto(event.currentTarget, operations.blockId, false)}
        onKeyDown={event => { if (event.key === 'ArrowRight') { event.preventDefault(); openTurnInto(event.currentTarget, operations.blockId, true); } }}
        onClick={event => openTurnInto(event.currentTarget, operations.blockId, event.detail === 0)}>
        <Icon name="heading" /><span className="wp-menu-label">{t('workspacePages.editor.turnInto')}</span>
        <span className="wp-menu-current">{blockLabel(operatedBlock?.type ?? '', operatedBlock?.attrs?.level)}</span><Icon name="right" /></Button>}
      <Button type="button" autoFocus={!turnable} onPointerEnter={() => setTurnInto(undefined)} onClick={() => {
        // the copy's id is decided here: both the edit and Ctrl+Z use it, so a block another screen adds meanwhile is never taken for the copy
        const copyId = newId();
        void store.edit(id, current => current.blocks.some(block => block.attrs?.blockId === copyId) ? [] : [{ type: 'duplicate', blockId: operations.blockId,
          at: current.blocks.findIndex(block => block.attrs?.blockId === operations.blockId) + 1, newBlockId: copyId }]).then(() => {
          const blocks = store.getState().docs[id]?.blocks ?? [];
          const at = blocks.findIndex(block => block.attrs?.blockId === copyId);
          const blockId = blocks[at]?.attrs?.blockId;
          if (!blockId) return;
          const copy = JSON.parse(JSON.stringify(blocks[at])) as Block;
          history.current.edits([{ kind: 'edits', undo: [{ type: 'delete', blockId }], redo: [{ type: 'insert', block: copy, at }] }], Date.now());
        });
        setOperations(undefined);
      }}><Icon name="copy" /><span className="wp-menu-label">{t('workspacePages.actions.duplicate')}</span></Button>
      {canComment && <Button type="button" onPointerEnter={() => setTurnInto(undefined)} onClick={() => { setComment({ anchor: operations.anchor, blockId: operations.blockId }); setOperations(undefined); }}>
        <Icon name="comment" /><span className="wp-menu-label">{t('workspacePages.comments.add')}</span></Button>}
      <Button type="button" onPointerEnter={() => setTurnInto(undefined)} onClick={() => moveBlock(operations.blockId, -1)}>
        <Icon name="up" /><span className="wp-menu-label">{t('workspacePages.editor.moveUp')}</span><kbd>Alt+↑</kbd></Button>
      <Button type="button" onPointerEnter={() => setTurnInto(undefined)} onClick={() => moveBlock(operations.blockId, 1)}>
        <Icon name="down" /><span className="wp-menu-label">{t('workspacePages.editor.moveDown')}</span><kbd>Alt+↓</kbd></Button>
      <hr className="wp-menu-sep" />
      <Button type="button" className="wp-danger" onPointerEnter={() => setTurnInto(undefined)} onClick={() => {
        void run(current => current.blocks.some(block => block.attrs?.blockId === operations.blockId)
          ? [{ type: 'delete', blockId: operations.blockId }] : []);
        // ノートテイカーの声の特徴（録った PC に置いた数）は、指されなくなったのを録った PC の整理が消す（core/voice/notes-voices.mjs）
        setOperations(undefined);
      }}><Icon name="trash" /><span className="wp-menu-label">{t('workspacePages.actions.delete')}</span></Button>
      {/* 画像・ファイルのブロックだけの、もう 1 つの削除。ブロックを消し、添付も Plus のごみ箱へ移す（通常の「削除」はブロックだけ。
          複製したブロックは同じ添付を指すので、通常の削除でファイルまで消さない） */}
      {!readOnly && capabilities.attachmentTrash === true && attachmentIdOf(doc.blocks.find(block => block.attrs?.blockId === operations.blockId)) !== undefined
        && <Button type="button" className="wp-danger" onClick={() => {
          void deleteAttachmentWithUndo({ store, pageId: id, blockId: operations.blockId, notify: options.notify,
            refreshUsage: () => refreshStorageUsage(storage?.client),
            manage: storage ? () => storage.open(storage.client.workspaces?.getState().current ?? '') : undefined });
          setOperations(undefined);
        }}><Icon name="trash" /><span className="wp-menu-label">{t('storage.attachment.delete')}</span></Button>}
    </Popover>}
    {turnInto && <Popover key={turnInto.focus ? 'keyboard' : 'pointer'} anchor={turnInto.anchor} role="dialog" label={t('workspacePages.editor.turnInto')} className="wp-actions wp-turn-into"
      close={() => { turnInto.opener.focus(); setTurnInto(undefined); }}>
      {turnChoices.map(([choice, level, label]) => <Button type="button" key={label} autoFocus={turnInto.focus && label === turnChoices[0][2]}
        onKeyDown={event => { if (event.key === 'ArrowLeft') { event.preventDefault(); turnInto.opener.focus(); setTurnInto(undefined); } }}
        onClick={() => { turnBlock(turnInto.blockId, choice, level); setTurnInto(undefined); setOperations(undefined); }}>{label}</Button>)}
    </Popover>}
    {linkEdit && <LinkEditor state={linkEdit} pages={pages.filter(page => page.id !== id)} where={placeOf}
      apply={(mark, attrs) => { formatSelection(linkEdit.selection, mark, attrs); closeLinkEditor(); }}
      open={openLink} close={closeLinkEditor} />}
    {menu && (menu.trigger === '[[' || menu.trigger === 'page' || (menu.trigger === '@' && pages.length > 0)) && <PagePicker
      anchor={menu.anchor} query={menu.query ?? ''} pages={pages.filter(page => page.id !== id)} where={placeOf}
      mentionNames={menu.trigger === '@' ? options.mentionNames : undefined} close={closeMenu}
      choosePage={insertPageReference} chooseMention={mention} />}
    {links && <Popover anchor={links.anchor} role="dialog" label={t('workspacePages.editor.linkDatabase')} className="wp-actions"
      close={() => setLinks(undefined)}>
      {LinkPicker ? <LinkPicker client={client} onSelect={linkDatabase} /> : <>
        {pages.filter(page => page.kind === 'database').map(page => <Button type="button" key={page.id}
          onClick={() => linkDatabase({ databaseId: page.id })}><Icon name="table" />{pageName(page)}</Button>)}
        {!pages.some(page => page.kind === 'database') && <p>{t('workspacePages.editor.noDatabases')}</p>}
      </>}
    </Popover>}
    </>}
  </div></PageRightPaneFrame>;
}


function PagePicker({ anchor, query, pages, where, mentionNames, close, choosePage, chooseMention }: {
  anchor: DOMRect | HTMLElement; query: string; pages: Page[]; where: (page: Page) => ReactNode;
  mentionNames?: string[]; close: () => void; choosePage: (id: string) => void; chooseMention: (name: string) => void;
}) {
  const [index, setIndex] = useState(0);
  useEffect(() => setIndex(0), [query]);
  const term = query.toLocaleLowerCase();
  const pageItems = pages.filter(page => pageName(page).toLocaleLowerCase().includes(term))
    .sort((left, right) => Number(pageName(right).toLocaleLowerCase().startsWith(term)) - Number(pageName(left).toLocaleLowerCase().startsWith(term)))
    .slice(0, 6).map(page => ({ kind: 'page' as const, id: page.id, label: pageName(page), icon: page.kind === 'database' ? 'table' as const : 'page' as const, where: where(page) }));
  const people = (mentionNames ?? []).filter(name => name.toLocaleLowerCase().includes(term)).slice(0, 6)
    .map(name => ({ kind: 'mention' as const, id: name, label: name, icon: undefined }));
  const items = [...pageItems, ...people];
  const selected = Math.min(index, Math.max(0, items.length - 1));
  useEffect(() => {
    const keys = (event: globalThis.KeyboardEvent) => {
      if (!['ArrowDown', 'ArrowUp', 'Enter', 'Escape'].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Escape') return close();
      if (event.key === 'Enter') {
        const item = items[selected];
        if (item) item.kind === 'page' ? choosePage(item.id) : chooseMention(item.label);
        return;
      }
      if (items.length) setIndex((selected + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length);
    };
    document.addEventListener('keydown', keys, true);
    return () => document.removeEventListener('keydown', keys, true);
  }, [close, items, selected, choosePage, chooseMention]);
  let row = -1;
  return <Popover anchor={anchor} role="listbox" label={t('workspacePages.editor.page')} className="wp-actions wp-page-picker" close={close}>
    {pageItems.length > 0 && <div className="wp-menu-group">{t('workspacePages.editor.pages')}</div>}
    {pageItems.map(item => { row++; const i = row; return <Button type="button" key={item.id} role="option" aria-selected={i === selected}
      onPointerMove={() => setIndex(i)} onPointerDown={event => event.preventDefault()} onClick={() => choosePage(item.id)}><Icon name={item.icon} /><span className="wp-pick-label">{item.label}</span>{item.where}</Button>; })}
    {people.length > 0 && <div className="wp-menu-group">{t('workspacePages.editor.members')}</div>}
    {people.map(item => { row++; const i = row; return <Button type="button" key={item.id} role="option" aria-selected={i === selected}
      onPointerMove={() => setIndex(i)} onPointerDown={event => event.preventDefault()} onClick={() => chooseMention(item.label)}><Icon name="people" /><span className="wp-pick-label">{item.label}</span></Button>; })}
    {!items.length && <p role="status">{t('workspacePages.editor.noPages')}</p>}
  </Popover>;
}

/** What was typed in the link window, when it is an address that can be a link (the same reading as a pasted address, plus mail addresses) */
const linkHref = (value: string) => wholeUrl(value.trim()) ?? (/^mailto:[^\s@]+@[^\s@]+$/iu.test(value.trim()) ? value.trim() : null);

function LinkEditor({ state, pages, where, apply, open, close }: {
  state: LinkState; pages: Page[]; where: (page: Page) => ReactNode;
  apply: (mark: string, attrs: Record<string, string> | null) => void; open: (href: string) => void; close: () => void;
}) {
  const existingUrl = state.mark?.type === 'link' ? state.mark.attrs?.href ?? '' : '';
  const [value, setValue] = useState(existingUrl);
  const [index, setIndex] = useState(0);
  const url = linkHref(value);
  const term = value.toLocaleLowerCase();
  const candidates = url ? [] : pages.filter(page => pageName(page).toLocaleLowerCase().includes(term)).slice(0, 5);
  const selected = Math.min(index, Math.max(0, candidates.length - 1));
  function submit() {
    if (url) apply('link', { href: url });
    else if (candidates[selected]) apply('page', { pageId: candidates[selected].id });
  }
  return <Popover anchor={state.selection.anchor} role="dialog" label={t('workspacePages.editor.link')} className="wp-link-editor" close={close}>
    <Input autoFocus aria-label={t('workspacePages.editor.link')} placeholder={t('workspacePages.editor.linkPlaceholder')} value={value}
      onChange={event => { setIndex(0); setValue(event.target.value); }}
      onKeyDown={event => {
        if (event.key === 'Enter') { event.preventDefault(); submit(); }
        else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && candidates.length) {
          event.preventDefault(); setIndex((selected + (event.key === 'ArrowDown' ? 1 : -1) + candidates.length) % candidates.length);
        } else if (event.key === 'Escape') close();
      }} />
    {existingUrl && <Button type="button" onClick={() => { open(existingUrl); close(); }}><Icon name="expand" />{t('workspacePages.editor.openUrl')}</Button>}
    {state.mark && <Button type="button" onClick={() => apply(state.mark!.type, null)}><Icon name="close" />{t('workspacePages.editor.removeLink')}</Button>}
    {url && <Button type="button" onClick={() => apply('link', { href: url })}><Icon name="link" /><span className="wp-pick-label">{url}</span></Button>}
    {!url && candidates.length > 0 && <div className="wp-menu-group">{t('workspacePages.editor.pages')}</div>}
    {!url && candidates.map((page, i) => <Button type="button" key={page.id} aria-selected={i === selected} onPointerMove={() => setIndex(i)}
      onClick={() => apply('page', { pageId: page.id })}><Icon name={page.kind === 'database' ? 'table' : 'page'} />
      <span className="wp-pick-label">{pageName(page)}</span>{where(page)}</Button>)}
    {!url && !candidates.length && <p role="status">{t('workspacePages.editor.noPages')}</p>}
  </Popover>;
}
