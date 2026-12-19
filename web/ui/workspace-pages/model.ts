import { t } from '../../i18n.mjs';
import { isKnownBlock as sharedIsKnownBlock, knownBlockTypes as sharedKnownBlockTypes } from '../../../core/workspace-data/document.mjs';
/** Where a page is kept: on this PC only, or on Plus (synced and shareable). */
export type Place = 'pc' | 'plus';
export type Page = {
  id: string; parentId: string | null; position: number; title: string;
  kind: 'page' | 'database' | 'row'; inline: boolean;
  /** Set by the screen when the host keeps pages in both places (WorkspaceClient.places): the place the page was read from. */
  place?: Place;
  access?: number;
  /** The reader's own permission and role in the workspace, when Plus tells it with the page (no one else's, no address). */
  viewer?: { access: 'read' | 'comment' | 'edit' | 'share'; role: string };
  generation: number; revision: number; createdAt: string; updatedAt: string;
};
export type Mark = { type: string; attrs?: Record<string, string> };
export type Block = {
  type: string;
  attrs?: {
    blockId?: string; level?: number; language?: string; start?: number; checked?: boolean;
    header?: string[]; rows?: string[][]; align?: ('left' | 'center' | 'right' | null)[];
    pageId?: string; attachmentId?: string; url?: string; name?: string; alt?: string;
    databaseId?: string; viewId?: string; display?: 'inline' | 'full' | 'linked';
    // notetaker (the shape is core/notetaker/record.mjs; null removes a key)
    title?: string | null; memo?: unknown; transcript?: unknown; summary?: unknown; format?: string | null; formatNote?: string | null;
    startedAt?: string | null; endedAt?: string | null; durationMs?: number | null; split?: string | null; origin?: unknown; voices?: unknown;
  };
  content?: Block[];
  text?: string;
  marks?: Mark[];
};
/** What Plus tells about the targets a page body points at. An entry is null when the target is unreadable, missing or in the trash (the three are not told apart). */
export type References = {
  attachments?: Record<string, { name?: string; mediaType?: string; size?: number } | null>;
  pages?: Record<string, { title?: string } | null>;
  databases?: Record<string, { title?: string; views?: Record<string, string | null> } | null>;
};
export type PageDocument = Page & { blocks: Block[]; references?: References };
export type HiddenReference = 'page' | 'database' | 'file';
/** The hidden form a block takes when its target's entry in `references` is null. Blocks without an entry (e.g. a linked view of another page, other versions of the host) are drawn as usual. */
export function hiddenReference(references: References | undefined, block: Block): HiddenReference | undefined {
  if (!references) return;
  const { type, attrs } = block;
  const unreadable = (entries: Record<string, unknown> | undefined, key: string | undefined) => Boolean(key && entries?.[key] === null);
  if (type === 'childPage') return unreadable(references.pages, attrs?.pageId) ? 'page' : undefined;
  if (type === 'databaseView') return unreadable(references.databases, attrs?.databaseId) ? 'database' : undefined;
  if (type === 'image' || type === 'file') return unreadable(references.attachments, attrs?.attachmentId) ? 'file' : undefined;
}
/**
 * The child-page blocks of `doc` that no longer belong to it, found by comparing the body with the tree (the tree is the truth):
 * the target page is now somebody else's child (it was moved), or is gone (deleted). This comparison is for display only. Markdown links carry a title, even when it is empty.
 * Only the block goes; the page it pointed to is never touched. A page that Plus cannot show is not told apart from a deleted one, so
 * for Plus only the "moved" case counts (a person who may not read the page keeps the block's lock row).
 */
export function staleChildPages(doc: Pick<PageDocument, 'id' | 'blocks'>, pages: readonly Page[], { ready, pc }: { ready: boolean; pc: boolean }): Set<string> {
  const stale = new Set<string>();
  if (!ready) return stale;
  for (const block of doc.blocks) {
    const { blockId, pageId } = block.attrs ?? {};
    if (block.type !== 'childPage' || block.attrs?.title != null || !blockId || !pageId) continue;
    const child = pages.find(page => page.id === pageId);
    if (child ? child.parentId !== doc.id : pc) stale.add(blockId);
  }
  return stale;
}
/** The block types this version draws: the one list core/workspace-data/document.mjs keeps for the relay and the host, read here (not copied). Anything else comes from a newer version. */
export const knownBlockTypes: ReadonlySet<string> = sharedKnownBlockTypes;
export const isKnownBlock = (type: string): boolean => sharedIsKnownBlock(type);
export type Point = { blockId: string; leaf: number; offset: number };
export type Selection = { start: Point; end: Point };
export type Comment = {
  id: string; threadId: string | null; blockId: string | null; selection: Selection | null;
  author: string; body: string; createdAt: string; resolvedAt: string | null;
};
export type SearchResult = { pageId: string; blockId: string | null; title: string; text: string; source: string };
/** One deletion in the workspace trash: the page it started from, and every page that went with it. */
export type TrashEntry = {
  deletionId: string; pageId: string; title: string; kind: Page['kind']; parentId: string | null; position: number;
  pageIds: string[]; deletedAt: string; place?: Place;
};
export type Segment = { blockId: string; path: number[]; segment: number };

export type Edit =
  | { type: 'insert'; block: Block; at?: number }
  | { type: 'move'; blockId: string; at: number }
  | { type: 'duplicate'; blockId: string; at: number; newBlockId?: string }
  | { type: 'attributes'; blockId: string; attributes: Block['attrs'] }
  | { type: 'delete'; blockId: string }
  | { type: 'ensureBlockIds' }
  | (Segment & { type: 'text'; at: number; remove: number; insert: string })
  | (Segment & { type: 'format'; at: number; length: number; mark: string; attrs: Record<string, string> | null });

export const rowTitle = (name: string) => name.trim() || t('workspacePages.actions.untitled');
export const pageName = (page: Pick<Page, 'kind' | 'title'>) =>
  page.kind === 'row' ? rowTitle(page.title) :
  page.title.trim() || (page.kind === 'database' ? t('workspacePages.database.newDatabase') : t('workspacePages.pages.newPage'));
export const newId = () => crypto.randomUUID();
export const paragraph = (text = ''): Block => ({
  type: 'paragraph', content: text ? [{ type: 'text', text }] : [],
});

export function textSplice(before: string, after: string) {
  // Offsets use UTF-16 for both DOM ranges and Yjs. Keep surrogate pairs intact when diffing.
  const source = [...before];
  const target = [...after];
  let start = 0;
  while (start < Math.min(source.length, target.length) && source[start] === target[start]) start++;
  let end = 0;
  while (end < Math.min(source.length, target.length) - start
    && source[source.length - 1 - end] === target[target.length - 1 - end]) end++;
  return {
    at: source.slice(0, start).join('').length,
    remove: source.slice(start, source.length - end).join('').length,
    insert: target.slice(start, target.length - end).join(''),
  };
}

/**
 * Co-editing: the field showed `base`, the person turned it into `mine`, and meanwhile someone else's edit turned it into `theirs`.
 * Re-applies the person's change on top of theirs, moving its position across their change, so neither side's characters are lost.
 * Where both inserted at the same place, theirs comes first; text they deleted that the person was replacing stays deleted.
 */
export function rebaseText(base: string, mine: string, theirs: string) {
  if (theirs === base) return mine;
  if (mine === base) return theirs;
  const own = textSplice(base, mine);
  const other = textSplice(base, theirs);
  const delta = other.insert.length - other.remove;
  const map = (position: number, end: boolean) => {
    if (position < other.at) return position;
    if (position > other.at + other.remove) return position + delta;
    if (other.remove === 0) return end && own.remove > 0 ? position : position + other.insert.length;
    // inside the range they replaced: a start goes after their text, an end before it
    if (position === other.at && !end) return other.at + other.insert.length;
    if (position === other.at + other.remove && end) return other.at + other.insert.length;
    return end ? other.at : other.at + other.insert.length;
  };
  const from = map(own.at, false);
  const to = Math.max(from, map(own.at + own.remove, true));
  return theirs.slice(0, from) + own.insert + theirs.slice(to);
}

/**
 * `block` (a paragraph with a single line of text) showing `text`. The page the editor holds can be a save behind what is on screen
 * (the characters just typed are still on their way), so a block read from it is brought up to what the field shows before it is kept.
 */
export function withText(block: Block, text: string): Block {
  const parts = (block.content ?? []).filter(part => part.type === 'text');
  const before = parts.map(part => part.text ?? '').join('');
  if (before === text) return block;
  const { at, remove, insert } = textSplice(before, text);
  const range = (start: number, end: number) => {
    let offset = 0;
    return parts.flatMap(part => {
      const value = part.text ?? '';
      const kept = value.slice(Math.max(0, start - offset), Math.max(0, end - offset));
      offset += value.length;
      return kept ? [{ ...part, text: kept }] : [];
    });
  };
  return { ...block, content: [...range(0, at), ...(insert ? [{ type: 'text', text: insert }] : []), ...range(at + remove, before.length)] };
}

export function segments(block: Block) {
  const result: Block[][] = [[]];
  for (const part of block.content ?? []) {
    if (part.type === 'hardBreak') result.push([]);
    else if (part.type === 'text') result.at(-1)?.push(part);
  }
  return result;
}

export function moveTarget(pages: Page[], sourceId: string, targetId: string, relation: 'before' | 'inside' | 'after') {
  const target = pages.find(page => page.id === targetId);
  if (!target || sourceId === targetId) return;
  const parentId = relation === 'inside' ? targetId : target.parentId;
  for (let parent = parentId; parent;) {
    if (parent === sourceId) return;
    parent = pages.find(page => page.id === parent)?.parentId ?? null;
  }
  // Each place (this PC / Plus) numbers its own top-level pages from 0: count only the target's place, or an edge drop lands at the wrong index
  const siblings = pages.filter(page => page.id !== sourceId && page.parentId === parentId && (relation === 'inside' || page.place === target.place))
    .sort((left, right) => left.position - right.position);
  const position = relation === 'inside' ? siblings.length
    : siblings.findIndex(page => page.id === targetId) + Number(relation === 'after');
  return { parentId, position };
}

export function safeMediaUrl(value?: string, schemes: string[] = ['https:', 'http:']) {
  if (!value || /^[\s/]*\/\//.test(value) || /[\s\\\x00-\x1f]/.test(value)) return;
  const scheme = /^[a-z][a-z\d+.-]*:/i.exec(value)?.[0].toLowerCase();
  return !scheme || schemes.includes(scheme) ? value : undefined;
}

/** A link in the text: what the saved document allows (core/workspace-data/document.mjs safeLink), so mailto: is kept too */
export const safeTextLink = (value?: string) => safeMediaUrl(value, ['https:', 'http:', 'mailto:']);
