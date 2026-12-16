import { t } from '../../../i18n.mjs';
import { Button, Input } from '../../components/Controls';
import { Fragment, useEffect, useId, useRef, useState, useSyncExternalStore, type ComponentType, type KeyboardEvent, type ReactNode } from 'react';
import { useStore } from 'zustand';
import { Icon } from '../Icon';
import { type Block, type Comment, type Page, type PageDocument, type Selection,
  hiddenReference, isKnownBlock, newId, pageName, paragraph, safeMediaUrl, segments } from '../model';
import type { PagePeer } from '../../data/workspace-http';
import { retryable, type PagesStore } from '../pages-store';
import type { WorkspaceClient } from '../workspace-client';
import { CommentPopover, CommentsPanel, type CommentTarget } from '../comments/Comments';
import { PageTitleField } from '../PageTitleField';
import { BackToChat } from '../BackToChat';
import { PageMenu, below, type PageMenuState } from '../tree/PageMenu';
import { MoveDialog, moveTargetOf } from '../MoveDialog';
import { placeIcon, placeName } from '../tree/PlaceDialogs';
import { structureAllowed, usePagesCapabilities } from '../database/capabilities';
import { BlockMenu, blockLabel, makeBlock, type BlockChoice } from './BlockMenu';
import { EditableText, fieldFor, offsets, restore, type TextField, type Highlight } from './EditableText';
import { PeerAvatars, PeerCarets, ownCursor } from './Presence';
import { Attachment, uploadAttachment } from './Attachments';
import { attachmentIdOf, deleteAttachmentWithUndo } from './delete-attachment';
import type { Notice } from '../delete-page';
import { MarkdownTable } from './MarkdownTable';
import { Notetaker, type NotetakerOwner } from '../notetaker/Notetaker';
import { Popover } from './Popover';
import { openExternalLink } from '../../../link-open.mjs';
import { SharedMarkdown } from './SharedMarkdown';
import { isStorageLimit } from '../../../../core/plus/storage.mjs';
import { PersonalBanner, StorageBanner, StorageFullAttachment } from '../../storage/StorageBanner';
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
export type DatabasePageProps = {
  client: WorkspaceClient; databaseId: string; viewId?: string; onBack: () => void; renderRowPage: RowPage;
  listOpener?: ReactNode; onShare?: () => void; onDelete?: () => void; onDeleteRow?: (rowId: string) => void; banner?: ReactNode;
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

type Menu = {
  anchor: DOMRect | HTMLElement; before?: string; field?: TextField;
  trigger?: '/' | '@' | '[[' | 'page'; query?: string; from?: number; to?: number;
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
const urlOf = (value: string) => {
  const text = value.trim();
  if (!text || /\s/u.test(text)) return;
  try {
    const url = new URL(text);
    return ['http:', 'https:', 'mailto:'].includes(url.protocol) ? safeMediaUrl(url.href) : undefined;
  } catch { return undefined; }
};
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
  const readOnly = client.readOnly || access === 'read';
  const capabilities = usePagesCapabilities(client);
  const pages = useStore(store, state => state.pages);
  const treeReady = useStore(store, state => state.treeReady);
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
  const upload = useRef<HTMLInputElement>(null);
  const uploadTarget = useRef<{ choice: 'image' | 'file'; before?: string; replace?: string }>(null);
  const drag = useRef('');
  const [menu, setMenu] = useState<Menu>();
  const [selected, setSelected] = useState<TextSelection>();
  const [comment, setComment] = useState<CommentTarget>();
  const [panel, showPanel] = useState(false);
  const [commentExcerpts, setCommentExcerpts] = useState<ReadonlyMap<string, string>>(new Map());
  const [operations, setOperations] = useState<{ anchor: HTMLElement; blockId: string }>();
  const [links, setLinks] = useState<{ anchor: HTMLElement | DOMRect; before?: string; replace?: string }>();
  const [linkEdit, setLinkEdit] = useState<LinkState>();
  const [turnInto, setTurnInto] = useState<{ anchor: DOMRect; opener: HTMLElement; blockId: string }>();
  const [focusBlock, setFocusBlock] = useState('');
  // the Markdown conversion just made (for Ctrl+Z), cleared by the next change to the text
  const conversion = useRef<{ kind: 'block'; blockId: string; block: Block; typed: string }
    | { kind: 'inline'; blockId: string; field: TextField; typed: string; start: number; length: number; mark: string } | undefined>(undefined);
  const [target, setTarget] = useState<string>();
  const [source, setSource] = useState('');
  const [diagramEdit, setDiagramEdit] = useState<Record<string, boolean>>({});
  const [sendingAttachment, setSendingAttachment] = useState(false);
  // 添付が保存容量で断られたときの、ファイル名（その添付の場所に「追加できませんでした」を出す）
  const [fullAttachment, setFullAttachment] = useState<string>();
  const storage = options.storage;
  const menuId = useId();
  const author = options.author ?? t('workspacePages.editor.you');
  const parent = pages.find(page => page.id === doc.parentId);

  useEffect(() => {
    if (!titleFocus || !pageTitle.current) return;
    pageTitle.current.focus();
    if (doc.kind !== 'database') store.setState({ focusTitle: undefined });
  }, [doc.kind, store, titleFocus]);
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

  function addBlock(block: Block, before?: string, replace?: string) {
    const insertion = store.insert(id, block, before, replace);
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

  function onText(field: TextField, value: string, base?: string) {
    // co-editing: the typing is merged with edits that arrived meanwhile, and the field shows the result
    const merged = store.typeText(id, field, value, base);
    conversion.current = undefined;
    if (merged === undefined) void store.writeText(id, field, value);
    if (!markdownShortcut(field, value) && !inlineMarkdown(field, value)) followCommand(field, value);
    else setMenu(undefined);
    return merged;
  }

  function replaceBlockType(block: Block, type: string, attrs: Block['attrs'] = {}, content: Block[] = []) {
    const index = doc.blocks.findIndex(item => item.attrs?.blockId === block.attrs?.blockId);
    if (index < 0 || !block.attrs?.blockId) return;
    const replacement = { ...block, type, attrs: { ...block.attrs, ...attrs }, content };
    void store.edit(id, () => [{ type: 'delete', blockId: block.attrs!.blockId! }, { type: 'insert', block: replacement, at: index }]);
  }

  function markdownShortcut(field: TextField, value: string) {
    if (field.path.length || field.element.closest('pre')) return false;
    const block = doc.blocks.find(item => item.attrs?.blockId === field.blockId);
    if (!block || !['paragraph', 'heading'].includes(block.type)) return false;
    const text = value.replace(/ /g, ' ');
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
    replaceBlockType(block, type, attrs, content);
    setFocusBlock(field.blockId);
    conversion.current = { kind: 'block', blockId: field.blockId, block, typed: value };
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
    field.element.textContent = plain;
    void store.writeText(id, field, plain).then(() => store.edit(id, () => [{ blockId: field.blockId, path: field.path, segment: field.segment,
      type: 'format', at: start, length: inner.length, mark, attrs: {} }]));
    requestAnimationFrame(() => restore(field.element, start + inner.length));
    conversion.current = { kind: 'inline', blockId: field.blockId, field, typed: value, start, length: inner.length, mark };
    return true;
  }

  /** Ctrl+Z right after a Markdown mark turned into formatting puts the typed characters back (the editor has no other undo). */
  function undoConversion(field: TextField) {
    const last = conversion.current;
    conversion.current = undefined;
    if (!last || last.blockId !== field.blockId) return false;
    if (last.kind === 'block') {
      const original = { ...last.block, content: paragraph(last.typed).content };
      void store.edit(id, current => {
        const index = current.blocks.findIndex(item => item.attrs?.blockId === last.blockId);
        return index < 0 ? [] : [{ type: 'delete', blockId: last.blockId }, { type: 'insert', block: original, at: index }];
      });
      setFocusBlock(last.blockId);
      return true;
    }
    void store.edit(id, () => [{ blockId: last.field.blockId, path: last.field.path, segment: last.field.segment,
      type: 'format', at: last.start, length: last.length, mark: last.mark, attrs: null }]).then(() => {
      field.element.textContent = last.typed;
      return store.writeText(id, field, last.typed);
    });
    restore(field.element, last.typed.length);
    return true;
  }

  function followCommand(field: TextField, value: string) {
    const caret = window.getSelection();
    if (field.element.closest('pre') || !caret?.rangeCount || !field.element.contains(caret.focusNode) || !caret.isCollapsed) {
      setMenu(undefined);
      return;
    }
    const range = caret.getRangeAt(0);
    const { from: to } = offsets(field.element, range);
    const before = value.slice(0, to);
    const brackets = /\[\[([^\]\n]*)$/u.exec(before);
    const command = /([/@])([^/@\s]*)$/u.exec(before);
    const trigger = brackets ? '[[' as const : command?.[1] as '/' | '@' | undefined;
    const query = brackets ? brackets[1] : command?.[2];
    if (!trigger || query === undefined || (trigger === '@' && !pages.length && !options.mentionNames?.length)) {
      setMenu(undefined);
      return;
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
    if (field) {
      const value = field.element.textContent ?? '';
      const next = value.slice(0, from) + value.slice(to);
      const active = doc.blocks.find(block => block.attrs?.blockId === field.blockId);
      if (!next && active?.type === 'paragraph' && segments(active).length === 1
        && !['childPage', 'databaseView'].includes(choice)) replace = field.blockId;
      else {
        field.element.textContent = next;
        void store.writeText(id, field, next);
      }
      before = after(field.blockId);
    }
    setMenu(undefined);
    if (choice === 'pageLink') {
      if (field) setMenu({ anchor, field, trigger: 'page', query: '', from, to });
      return;
    }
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
    } else addBlock(makeBlock(choice, level), before, replace);
  }

  function insertPageReference(pageId: string) {
    const field = menu?.field;
    if (!field || menu?.from === undefined || menu.to === undefined) return;
    const target = pages.find(page => page.id === pageId);
    if (!target) return;
    const title = pageName(target);
    const value = field.element.textContent ?? '';
    const at = menu.from;
    const next = value.slice(0, at) + title + ' ' + value.slice(menu.to);
    field.element.textContent = next;
    void store.writeText(id, field, next).then(() => store.edit(id, () => [{ blockId: field.blockId, path: field.path, segment: field.segment,
      type: 'format', at, length: title.length, mark: 'page', attrs: { pageId } }]));
    closeMenu();
    restore(field.element, at + title.length + 1);
  }

  function formatSelection(selection: TextSelection, mark: string, attrs: Record<string, string> | null) {
    void store.edit(id, () => selection.parts.map(({ blockId, path, segment, from, to }) => ({
      type: 'format' as const, blockId, path, segment, at: from, length: to - from, mark, attrs,
    })));
  }

  function openLinkEditor(selection = editor.current ? selectedText(editor.current) : undefined) {
    if (!selection) return;
    setLinkEdit({ selection, mark: markInSelection(doc, selection) });
    setSelected(undefined);
  }

  /** Closes the link window and gives the keyboard back to the text it was opened from. */
  function closeLinkEditor() {
    const element = linkEdit?.selection.parts[0]?.element;
    setLinkEdit(undefined);
    if (element?.isConnected) element.focus({ preventScroll: true });
  }

  function pasteLink(field: TextField, text: string) {
    const url = urlOf(text);
    const caret = window.getSelection();
    if (!url || !caret?.rangeCount || !field.element.contains(caret.getRangeAt(0).commonAncestorContainer)) return false;
    const range = caret.getRangeAt(0);
    const { from, to } = offsets(field.element, range);
    if (to > from) {
      void store.edit(id, () => [{ blockId: field.blockId, path: field.path, segment: field.segment,
        type: 'format', at: from, length: to - from, mark: 'link', attrs: { href: url } }]);
      return true;
    }
    const value = field.element.textContent ?? '';
    const next = value.slice(0, from) + url + value.slice(to);
    field.element.textContent = next;
    void store.writeText(id, field, next).then(() => store.edit(id, () => [{ blockId: field.blockId, path: field.path, segment: field.segment,
      type: 'format', at: from, length: url.length, mark: 'link', attrs: { href: url } }]));
    restore(field.element, from + url.length);
    return true;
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
    void store.edit(id, () => [{ blockId: field.blockId, path: field.path, segment: field.segment,
      type: 'format', at, length: text.length, mark: 'mention', attrs: { name } }]);
    closeMenu();
    restore(field.element, at + text.length + 1);
  }

  function textKey(event: KeyboardEvent, field: TextField) {
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'z' && conversion.current) {
      if (undoConversion(field)) { event.preventDefault(); return; }
    }
    if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'k') {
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
    if (event.key !== 'Enter') return;
    event.preventDefault();
    const range = window.getSelection();
    const value = field.element.textContent ?? '';
    const position = range?.rangeCount ? offsets(field.element, range.getRangeAt(0)) : { from: value.length, to: value.length };
    const prefix = value.slice(0, position.from);
    const suffix = value.slice(position.to);
    field.element.textContent = prefix;
    void store.writeText(id, field, prefix);
    const block = doc.blocks.find(item => item.attrs?.blockId === field.blockId);
    const type = block?.type;
    const next = type === 'checklistItem' ? { ...paragraph(suffix), type, attrs: { checked: false } }
      : (type === 'bulletList' || type === 'orderedList') && prefix
        ? { type, attrs: type === 'orderedList' ? { start: (block?.attrs?.start ?? 1) + (block?.content?.length ?? 1) } : undefined,
            content: [{ type: 'listItem', content: [paragraph(suffix)] }] } : paragraph(suffix);
    addBlock(next, after(field.blockId));
  }

  // 「種類を変える」: 文字のブロック（段落・見出し・チェック）を、別の文字のブロックに置き換える。文字の中身（太字・リンクなど）は引き継ぐ
  const turnChoices: [BlockChoice, number | undefined, string][] = [
    ['paragraph', undefined, t('workspacePages.properties.text')],
    ['heading', 1, t('workspacePages.editor.heading1')], ['heading', 2, t('workspacePages.editor.heading2')], ['heading', 3, t('workspacePages.editor.heading3')],
    ['bulletList', undefined, t('workspacePages.editor.bulletList')], ['orderedList', undefined, t('workspacePages.editor.numberedList')],
    ['checklistItem', undefined, t('workspacePages.editor.checklist')], ['blockquote', undefined, t('workspacePages.editor.quote')],
  ];
  const turnable = !readOnly && Boolean(operations) && ['paragraph', 'heading', 'checklistItem'].includes(doc.blocks.find(block => block.attrs?.blockId === operations?.blockId)?.type ?? '');

  function openTurnInto(opener: HTMLElement, blockId: string) {
    const rect = opener.getBoundingClientRect();
    setTurnInto({ anchor: new DOMRect(rect.right + 4, rect.top - 8, 0, rect.height), opener, blockId });
  }

  function turnBlock(blockId: string, choice: BlockChoice, level?: number) {
    const block = doc.blocks.find(item => item.attrs?.blockId === blockId);
    if (!block) return;
    const text = block.content ?? [];
    const attrs = choice === 'heading' ? { level: level ?? 2 } : choice === 'checklistItem' ? { checked: false } : {};
    const content: Block[] = choice === 'bulletList' || choice === 'orderedList' ? [{ type: 'listItem', content: [{ type: 'paragraph', content: text }] }]
      : choice === 'blockquote' ? [{ type: 'paragraph', content: text }] : text;
    const { level: _level, checked: _checked, ...kept } = block.attrs ?? {};
    const index = doc.blocks.indexOf(block);
    setFocusBlock(blockId);
    void store.edit(id, () => [{ type: 'delete', blockId }, { type: 'insert', block: { type: choice, attrs: { ...kept, ...attrs }, content }, at: index }]);
  }

  function moveBlock(blockId: string, direction: number) {
    setOperations(undefined);
    setFocusBlock(blockId);
    void store.edit(id, current => {
      const index = current.blocks.findIndex(block => block.attrs?.blockId === blockId);
      const at = index + direction;
      return index < 0 || at < 0 || at >= current.blocks.length ? [] : [{ type: 'move', blockId, at }];
    });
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

  function format(mark: string) {
    if (!selected) return;
    const tag = { bold: 'strong', italic: 'em', underline: 'u', code: 'code' }[mark];
    const selection = window.getSelection();
    const anchor = selection?.anchorNode;
    const remove = tag && anchor?.parentElement?.closest(tag);
    void store.edit(id, () => selected.parts.map(({ blockId, path, segment, from, to }) => ({
      type: 'format', blockId, path, segment, at: from, length: to - from, mark, attrs: remove ? null : {},
    })));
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
            label={blockLabel(type, attrs.level)} placeholder={placeholder} multiline={type === 'codeBlock' || type === 'mermaid'} readOnly={readOnly} live={Boolean(access)}
            highlights={highlights(blockId, leaf, parts.reduce((length, part) => length + (part.text?.length ?? 0), 0))}
            menuId={menu?.field?.blockId === blockId && menu.field.segment === segment && menu.field.path.join('.') === path.join('.') ? menuId : undefined}
            onValue={onText} onKey={textKey} onThread={openThread} onPage={pageId => open([pageId])} onPasteText={pasteLink} />
        </Fragment>;
      });
    }
    const attributes = (patch: Block['attrs'], key?: string) => {
      void store.edit(id, () => [{ type: 'attributes', blockId, attributes: patch }], key);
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
              readOnly={readOnly} onChange={event => attributes({ language: event.target.value }, blockId + ':language')} /> : <small>mermaid</small>}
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
      case 'markdownTable': return <MarkdownTable attrs={attrs} write={readOnly ? undefined : patch => attributes(patch, blockId + ':table')} />;
      case 'notetaker': return <Notetaker attrs={attrs} write={readOnly ? undefined : (patch, key) => attributes(patch as Block['attrs'], key ? `${blockId}:${key}` : undefined)}
        owner={notetakerOwner(blockId)} />;
      case 'image':
      case 'file': return <Attachment attrs={attrs} image={type === 'image'} client={client} pageId={id} />;
      case 'childPage': {
        const child = pages.find(page => page.id === attrs.pageId);
        const removed = Boolean(attrs.pageId) && treeReady && !child; // 削除したあとも親の本文にはリンクの行が残る。行き先が無いと分かる表示にする
        return <Button type="button" className="wp-page-link" disabled={!attrs.pageId || removed}
          onClick={() => attrs.pageId && open([attrs.pageId])}>
          <Icon name="page" />{child ? pageName(child) : removed ? t('workspacePages.editor.removedPage') : t('workspacePages.editor.childPage')}{!removed && <Icon name="right" />}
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

  function insertGap(before?: string) {
    return <div className="wp-block-gap" data-target={target === (before ?? 'end') || undefined}
      onDragOver={event => {
        if (!drag.current) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        setTarget(before ?? 'end');
      }} onDragLeave={() => setTarget(undefined)}
      onDrop={event => {
        event.preventDefault();
        const blockId = drag.current;
        drag.current = '';
        setTarget(undefined);
        setSource('');
        if (blockId && before !== blockId) void store.edit(id, current => {
          const siblings = current.blocks.filter(block => block.attrs?.blockId !== blockId);
          const index = siblings.findIndex(block => block.attrs?.blockId === before);
          return [{ type: 'move', blockId, at: index < 0 ? siblings.length : index }];
        });
      }}>
    </div>;
  }

  const quota = sync?.quota && quotaLabels[sync.quota.kind];
  const status = readOnlyUntil ? t('workspacePages.move.readOnlyUntil', { date: readOnlyUntil })
    : sync?.status === 'quota-exceeded' ? (quota ? t('workspacePages.editor.namedQuotaExceeded', { quota }) : t('workspacePages.editor.quotaExceeded'))
    : pending || sync?.dirty ? t('workspacePages.actions.pending') : t('workspacePages.editor.saved');
  const LinkPicker = options.DatabaseLinkPicker;
  return <div className="wp-editor">
    {row && onShare && <Button type="button" className="btn" onClick={onShare}>{t('workspacePages.sharing.title')}</Button>}
    {!row && <header className="wp-top">
      {listOpener}
      <strong>{pageName(doc)}</strong>
      <BackToChat />
      {expiredMove && moveTo === 'pc' && <Button type="button" className="btn" onClick={() => setMoving(true)}>{t('workspacePages.move.toPc')}</Button>}
      {!expiredMove && onShare && <Button type="button" className="btn" onClick={onShare}>{t('workspacePages.sharing.title')}</Button>}
      {(onDelete || onShare || moveTo) && <Button type="button" className="wp-icon-button" aria-haspopup="menu" aria-expanded={Boolean(pageMenu)}
        aria-label={t('workspacePages.pages.pageActions')}
        onClick={event => setPageMenu({ anchor: below(event.currentTarget), opener: event.currentTarget })}><Icon name="more" /></Button>}
      {canComment && <Button ref={commentsButton} type="button" className="wp-icon-button" aria-label={t('workspacePages.comments.title')} aria-expanded={panel}
        onClick={() => showPanel(!panel)}><Icon name="comment" /></Button>}
    </header>}
    {pageMenu && <PageMenu onShare={onShare} state={pageMenu} onClose={() => setPageMenu(null)}
      onMove={moveTo ? () => { setMoving(true); setPageMenu(null); } : undefined}
      moveLabel={moveTo ? t(moveTo === 'pc' ? 'workspacePages.move.toPc' : 'workspacePages.move.toPlus') : undefined}
      onDelete={onDelete && (() => onDelete(id))} />}
    {moving && moveTo && <MoveDialog store={store} pages={[{ ...doc, place }]} to={moveTo} openPlan={openPlan} onClose={() => setMoving(false)} onOpen={next => open([next])} />}
    {!row && <PersonalBanner />}
    {!row && storage && <StorageBanner client={storage.client} openStorage={storage.open} />}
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
          {parent ? <Button type="button" className="wp-page-link" onClick={() => open([parent.id])}><Icon name="back" />{pageName(parent)}</Button>
            : place && states?.pc && states.plus !== 'none'
              ? <p className="wp-kicker wp-place-mark">{placeIcon(place)}{placeName(place)}</p>
              : <p className="wp-kicker">{options.workspaceName ?? team ?? t('workspacePages.pages.workspace')}</p>}
          <PageTitleField readOnly={readOnly} inputRef={pageTitle}
            label={doc.kind === 'database' ? t('workspacePages.database.name') : t('workspacePages.editor.pageTitle')}
            placeholder={pageName({ ...doc, title: '' })} value={doc.title}
            onCommit={next => store.rename(id, next)}
            onBlur={() => { if (doc.kind === 'database' && titleFocus) store.setState({ focusTitle: undefined }); }}
            onEnter={() => {
              if (doc.kind === 'database' && options.DatabasePage) { store.setState({ focusTitle: undefined }); return; }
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
        <div ref={editor} className="wp-blocks" aria-label={t('workspacePages.editor.pageBody')}>
          {doc.blocks.map(block => {
            const blockId = block.attrs?.blockId;
            if (!blockId) return null;
            const threads = comments.filter(thread => !thread.threadId && !thread.resolvedAt && thread.blockId === blockId);
            return <Fragment key={blockId}>{!readOnly && insertGap(blockId)}
              <div ref={node => { if (node) blockNodes.current.set(blockId, node); else blockNodes.current.delete(blockId); }}
                className="wp-block" data-wp-block={blockId} data-grabbed={source === blockId || undefined}>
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
                    if (threads.length === 1) openThread(threads[0].id, event.currentTarget);
                    else showPanel(true);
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
    {panel && <CommentsPanel comments={comments} excerpts={commentExcerpts} close={() => {
      showPanel(false);
      requestAnimationFrame(() => commentsButton.current?.focus({ preventScroll: true }));
    }}
      open={openThread} add={readOnly ? undefined : anchor => setComment({ anchor })} />}
    {menu && menu.trigger !== '[[' && menu.trigger !== 'page' && !(menu.trigger === '@' && pages.length > 0) && <BlockMenu key={menu.field ? menu.trigger + (menu.query ?? '') : 'insert'} id={menuId}
      anchor={menu.anchor} query={menu.query ?? ''} choose={choose} close={closeMenu} allowed={capabilities.blocks}
      hidden={structureAllowed(capabilities) ? undefined : ['childPage', 'databaseView']}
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
    {operations && <Popover anchor={operations.anchor} role="dialog" label={t('workspacePages.editor.blockActions')} className="wp-actions"
      close={() => { operations.anchor.focus(); setOperations(undefined); }}>
      {turnable && <Button type="button" autoFocus aria-haspopup="menu" aria-expanded={Boolean(turnInto)}
        onPointerEnter={event => openTurnInto(event.currentTarget, operations.blockId)}
        onKeyDown={event => { if (event.key === 'ArrowRight') { event.preventDefault(); openTurnInto(event.currentTarget, operations.blockId); } }}
        onClick={event => openTurnInto(event.currentTarget, operations.blockId)}><span className="wp-menu-label">{t('workspacePages.editor.turnInto')}</span><Icon name="right" /></Button>}
      <Button type="button" autoFocus={!turnable} onPointerEnter={() => setTurnInto(undefined)} onClick={() => moveBlock(operations.blockId, -1)}>{t('workspacePages.editor.moveUp')}<kbd>Alt+↑</kbd></Button>
      <Button type="button" onClick={() => moveBlock(operations.blockId, 1)}>{t('workspacePages.editor.moveDown')}<kbd>Alt+↓</kbd></Button>
      <Button type="button" onClick={() => {
        void store.edit(id, current => [{ type: 'duplicate', blockId: operations.blockId,
          at: current.blocks.findIndex(block => block.attrs?.blockId === operations.blockId) + 1 }]);
        setOperations(undefined);
      }}>{t('workspacePages.actions.duplicate')}</Button>
      {canComment && <Button type="button" onClick={() => { setComment({ anchor: operations.anchor, blockId: operations.blockId }); setOperations(undefined); }}>{t('workspacePages.comments.add')}</Button>}
      <Button type="button" onClick={() => {
        void store.edit(id, current => current.blocks.some(block => block.attrs?.blockId === operations.blockId)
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
    {turnInto && <Popover anchor={turnInto.anchor} role="dialog" label={t('workspacePages.editor.turnInto')} className="wp-actions wp-turn-into"
      close={() => { turnInto.opener.focus(); setTurnInto(undefined); }}>
      {turnChoices.map(([choice, level, label]) => <Button type="button" key={label} autoFocus={label === turnChoices[0][2]}
        onKeyDown={event => { if (event.key === 'ArrowLeft') { event.preventDefault(); turnInto.opener.focus(); setTurnInto(undefined); } }}
        onClick={() => { turnBlock(turnInto.blockId, choice, level); setTurnInto(undefined); setOperations(undefined); }}>{label}</Button>)}
    </Popover>}
    {linkEdit && <LinkEditor state={linkEdit} pages={pages.filter(page => page.id !== id && page.kind !== 'database')}
      apply={(mark, attrs) => { formatSelection(linkEdit.selection, mark, attrs); closeLinkEditor(); }}
      close={closeLinkEditor} />}
    {menu && (menu.trigger === '[[' || menu.trigger === 'page' || (menu.trigger === '@' && pages.length > 0)) && <PagePicker
      anchor={menu.anchor} query={menu.query ?? ''} pages={pages.filter(page => page.id !== id && page.kind !== 'database')}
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
  </div>;
}


function PagePicker({ anchor, query, pages, mentionNames, close, choosePage, chooseMention }: {
  anchor: DOMRect | HTMLElement; query: string; pages: Page[];
  mentionNames?: string[]; close: () => void; choosePage: (id: string) => void; chooseMention: (name: string) => void;
}) {
  const [index, setIndex] = useState(0);
  const term = query.toLocaleLowerCase();
  const pageItems = pages.filter(page => pageName(page).toLocaleLowerCase().includes(term))
    .sort((left, right) => Number(pageName(right).toLocaleLowerCase().startsWith(term)) - Number(pageName(left).toLocaleLowerCase().startsWith(term)))
    .slice(0, 6).map(page => ({ kind: 'page' as const, id: page.id, label: pageName(page)}));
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
      onPointerMove={() => setIndex(i)} onClick={() => choosePage(item.id)}>{<Icon name="page" />}<span>{item.label}</span></Button>; })}
    {people.length > 0 && <div className="wp-menu-group">{t('workspacePages.editor.members')}</div>}
    {people.map(item => { row++; const i = row; return <Button type="button" key={item.id} role="option" aria-selected={i === selected}
      onPointerMove={() => setIndex(i)} onClick={() => chooseMention(item.label)}><Icon name="people" /><span>{item.label}</span></Button>; })}
    {!items.length && <p role="status">{t('workspacePages.editor.noPages')}</p>}
  </Popover>;
}

function LinkEditor({ state, pages, apply, close }: {
  state: LinkState; pages: Page[];
  apply: (mark: string, attrs: Record<string, string> | null) => void; close: () => void;
}) {
  const existingUrl = state.mark?.type === 'link' ? state.mark.attrs?.href ?? '' : '';
  const [value, setValue] = useState(existingUrl);
  const [index, setIndex] = useState(0);
  const url = urlOf(value);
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
    {existingUrl && <>
      <Button type="button" onClick={() => { openExternalLink(existingUrl); close(); }}><Icon name="expand" />{t('workspacePages.editor.openUrl')}</Button>
      <Button type="button" onClick={() => apply('link', null)}><Icon name="close" />{t('workspacePages.editor.removeLink')}</Button>
    </>}
    {url && <Button type="button" onClick={() => apply('link', { href: url })}><Icon name="link" /><span>{url}</span></Button>}
    {!url && candidates.map((page, i) => <Button type="button" key={page.id} aria-selected={i === selected} onPointerMove={() => setIndex(i)}
      onClick={() => apply('page', { pageId: page.id })}>{<Icon name="page" />}<span>{pageName(page)}</span></Button>)}
    {!url && !candidates.length && <p role="status">{t('workspacePages.editor.noPages')}</p>}
  </Popover>;
}
