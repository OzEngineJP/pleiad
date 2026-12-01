import { t } from '../../i18n.mjs';
export type Page = {
  id: string; parentId: string | null; position: number; title: string;
  kind: 'page' | 'database' | 'row'; inline: boolean;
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
  };
  content?: Block[];
  text?: string;
  marks?: Mark[];
};
export type PageDocument = Page & { blocks: Block[] };
/** The block types this version draws (the same list as core/workspace-data/document.mjs). Anything else comes from a newer version. */
export const knownBlockTypes = new Set(['paragraph', 'heading', 'checklistItem', 'codeBlock', 'mermaid', 'toggleTitle',
  'bulletList', 'orderedList', 'listItem', 'blockquote', 'pageToggle', 'pageCallout',
  'horizontalRule', 'hardBreak', 'childPage', 'markdownTable', 'databaseView', 'image', 'file']);
export const isKnownBlock = (type: string) => knownBlockTypes.has(type);
export type Point = { blockId: string; leaf: number; offset: number };
export type Selection = { start: Point; end: Point };
export type Comment = {
  id: string; threadId: string | null; blockId: string | null; selection: Selection | null;
  author: string; body: string; createdAt: string; resolvedAt: string | null;
};
export type SearchResult = { pageId: string; blockId: string | null; title: string; text: string; source: string };
export type Segment = { blockId: string; path: number[]; segment: number };

export type Edit =
  | { type: 'insert'; block: Block; at?: number }
  | { type: 'move' | 'duplicate'; blockId: string; at: number }
  | { type: 'attributes'; blockId: string; attributes: Block['attrs'] }
  | { type: 'delete'; blockId: string }
  | { type: 'ensureBlockIds' }
  | (Segment & { type: 'text'; at: number; remove: number; insert: string })
  | (Segment & { type: 'format'; at: number; length: number; mark: string; attrs: Record<string, string> | null });

export const pageName = (page: Pick<Page, 'kind' | 'title'>) =>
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
  const siblings = pages.filter(page => page.id !== sourceId && page.parentId === parentId)
    .sort((left, right) => left.position - right.position);
  const position = relation === 'inside' ? siblings.length
    : siblings.findIndex(page => page.id === targetId) + Number(relation === 'after');
  return { parentId, position };
}

export function safeMediaUrl(value?: string) {
  if (!value || /^[\s/]*\/\//.test(value) || /[\s\\\x00-\x1f]/.test(value)) return;
  const scheme = /^[a-z][a-z\d+.-]*:/i.exec(value)?.[0].toLowerCase();
  return !scheme || scheme === 'https:' || scheme === 'http:' ? value : undefined;
}
