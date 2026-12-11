import { randomUUID } from 'node:crypto';
import * as Y from 'yjs';
import { blocksOf, insertBlock, validateNode, withPath } from './document.mjs';
import { writeMarkdown } from './markdown.mjs';
import { normalizeView, projectView, rowCalculator, typeEnvironment } from '../workspace-data-core/database.mjs';
import { isId, isObject, WorkspaceError } from '../workspace-data-core/validation.mjs';

/**
 * The AI's page operations (workspace.search / readPage / writePage / queryDatabase / createTask) on the pages kept on
 * this PC. They answer in the same shapes and keep the same limits as Plus (services/api workspace-agent-routes and
 * services/collab agent-page in pleiad-plus), so an agent does not need to know where a page is kept.
 * data is an open store from openWorkspaceStore (index.mjs).
 */

export const versionOf = page => `${page.generation}:${page.revision}`;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// What appendBlocks accepts and each block's own attributes (the same list and limits as Plus)
const APPEND_BLOCKS = 500;
const APPEND_NODES = 5_000;
const APPEND_CHARS = 64_000;
const APPEND_DEPTH = 16;
const SEARCH_LIMIT = 25;
const QUERY_LIMIT = 100;
const VALUE_TEXT_LIMIT = 8_000;
const VALUE_LIST_LIMIT = 100;
const appendable = {
  paragraph: [], heading: ['level'], bulletList: [], orderedList: ['start'], listItem: [], checklistItem: ['checked'],
  blockquote: [], codeBlock: ['language'], mermaid: [], horizontalRule: [], markdownTable: ['header', 'rows', 'align'],
  pageCallout: [], pageToggle: [], toggleTitle: [],
};
const replaceable = new Set(['paragraph', 'heading', 'checklistItem', 'codeBlock']);
const PAGE_CHANGED = 'The page or block changed. Run workspace.readPage before editing again.';
const BLOCK_CHANGED = 'Block changed. Run workspace.readPage before editing again.';
const invalid = field => new WorkspaceError('INVALID', 'Invalid ' + field);

function* elements(parent) {
  for (const node of parent.toArray()) {
    if (!(node instanceof Y.XmlElement)) continue;
    yield node;
    yield* elements(node);
  }
}

function checkAppend(blocks) {
  if (!Array.isArray(blocks) || blocks.length < 1 || blocks.length > APPEND_BLOCKS) throw invalid('blocks');
  let nodes = 0;
  let chars = 0;
  // 断るときは、どこが悪いか（blocks[1].content[0] など）と、型・項目の名前を添える
  const visit = (node, depth, path) => {
    if (!isObject(node) || depth > APPEND_DEPTH || ++nodes > APPEND_NODES) throw invalid(path);
    if (node.type === 'text') {
      if (typeof node.text !== 'string') throw invalid(path + '.text');
      chars += node.text.length;
      return;
    }
    const allowed = appendable[node.type];
    if (!allowed) throw invalid(path + ' blockType ' + String(node.type));
    const extra = Object.keys(node.attrs ?? {}).find(key => !allowed.includes(key));
    if (extra !== undefined) throw invalid(path + '.attrs.' + extra);
    for (const [index, child] of (node.content ?? []).entries()) visit(child, depth + 1, path + '.content[' + index + ']');
  };
  for (const [index, block] of blocks.entries()) visit(block, 1, 'blocks[' + index + ']');
  if (chars > APPEND_CHARS) throw invalid('blocks');
  for (const [index, block] of blocks.entries()) {
    try { validateNode(block); } catch (error) { throw withPath(error, 'blocks[' + index + ']'); }
  }
}

function append(doc, blockId, blocks) {
  if (blockId !== null) throw invalid('blockId');
  checkAppend(blocks);
  const ids = blocks.map(block => insertBlock(doc, { ...block, attrs: { ...block.attrs, blockId: randomUUID() } }));
  return ids[0];
}

function replace(doc, blockId, text) {
  if (!uuid.test(blockId ?? '')) throw invalid('blockId');
  if (typeof text !== 'string' || text.length > 16_000 || /[\x00-\x1f]/.test(text)) throw invalid('text');
  const matches = [...elements(doc.getXmlFragment('default'))].filter(node => node.getAttribute('blockId') === blockId);
  if (matches.length !== 1) throw new WorkspaceError('CONFLICT', BLOCK_CHANGED);
  const [element] = matches;
  if (!replaceable.has(element.nodeName)) throw invalid('blockType');
  element.delete(0, element.length);
  const content = new Y.XmlText();
  if (text) content.insert(0, text);
  element.insert(0, [content]);
  return blockId;
}

// A cell value as the AI reads it: the value shapes workspace.queryDatabase declares, else nothing
function agentValue(value) {
  if (value == null) return null;
  if (typeof value === 'string') return value.slice(0, VALUE_TEXT_LIMIT);
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean') return value;
  if (Array.isArray(value)) return value.filter(isId).slice(0, VALUE_LIST_LIMIT);
  if (isObject(value) && typeof value.date === 'string' && Object.keys(value).length === 1) return { date: value.date };
  if (isObject(value) && typeof value.instant === 'string') return { instant: value.instant, timeZone: String(value.timeZone ?? 'UTC') };
  return null;
}

export function localAgent(data, { clock = () => new Date() } = {}) {
  const findRow = id => {
    try { return data.getRow({ id }); } catch (error) { if (error.code === 'NOT_FOUND') return undefined; throw error; }
  };
  return {
    search({ query = '', limit = SEARCH_LIMIT } = {}) {
      if (typeof query !== 'string' || query.length > 256) throw invalid('query');
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw invalid('limit');
      const needle = query.trim().toLowerCase();
      const matches = data.listPages({ all: true, showInternal: true }).filter(page => page.title.toLowerCase().includes(needle));
      return { pages: matches.slice(0, limit).map(page => ({
        pageId: page.id, title: page.title, kind: page.kind, databaseId: page.kind === 'row' ? page.parentId : null,
      })), more: matches.length > limit };
    },
    readPage({ pageId }) {
      // 子ページとデータベースは、今の題名で読めるようにする（ブロックに残る題名は作ったときのもの）
      let titles;
      const titleOf = id => (titles ??= new Map(data.listPages({ all: true, showInternal: true }).map(page => [page.id, page.title]))).get(id);
      return data.transfer.withDocument(pageId, (doc, entry) => ({
        pageId, title: entry.title, version: versionOf(entry), markdown: writeMarkdown(blocksOf(doc), { titleOf }),
        blocks: [...elements(doc.getXmlFragment('default'))].flatMap(node => {
          const id = node.getAttribute('blockId');
          return typeof id === 'string' && uuid.test(id) ? [{ id, type: node.nodeName }] : [];
        }),
      }));
    },
    writePage({ pageId, baseVersion, blockId = null, change, requestId }) {
      const input = { pageId, baseVersion, blockId, change };
      return data.transfer.once(requestId, 'agentWritePage', input, () => data.transfer.withDocument(pageId, (doc, entry) => {
        if (versionOf(entry) !== baseVersion) throw new WorkspaceError('CONFLICT', PAGE_CHANGED);
        let written;
        doc.transact(() => {
          if (change?.kind === 'appendBlocks') written = append(doc, blockId, change.blocks);
          else if (change?.kind === 'replaceText') written = replace(doc, blockId, change.text);
          else throw invalid('change');
        });
        const page = data.transfer.persistDocument(doc, entry);
        return { pageId, blockId: written, version: versionOf(page) };
      }));
    },
    queryDatabase({ databaseId, viewId, filters, sorts, offset = 0, limit = QUERY_LIMIT }) {
      const definition = data.getDatabase({ id: databaseId });
      const stored = viewId === undefined ? null : definition.views.find(view => view.id === viewId);
      if (viewId !== undefined && !stored) throw new WorkspaceError('NOT_FOUND', 'View does not exist');
      // The query's filters and sorts take the place of the view's (as on Plus); the table shows every column
      const { columns: _columns, groupBy: _groupBy, subItems: _subItems, ...settings } = {
        ...stored?.settings, ...(filters !== undefined && { filters }), ...(sorts !== undefined && { sorts }) };
      const describe = typeEnvironment(id => data.transfer.database(id));
      const view = normalizeView(definition, { id: stored?.id ?? databaseId, name: stored?.name ?? 'query', kind: 'table', settings }, describe);
      const read = rowCalculator({ getRow: findRow, getDatabase: id => data.transfer.database(id), now: clock().toISOString() });
      const projected = projectView(definition, data.transfer.rows(databaseId), view, read, { offset, limit });
      return {
        properties: definition.properties.map(property => ({ id: property.id, name: property.name, kind: property.kind,
          options: (property.options ?? []).map(option => ({ id: option.id, label: option.label })) })),
        rows: projected.rows.map(row => ({ id: row.id, title: row.title, version: row.version,
          values: Object.fromEntries(definition.properties.map(property => [property.id, agentValue(row.values[property.id]?.value)])) })),
        nextOffset: projected.nextOffset,
      };
    },
    createTask({ databaseId, title, values = {}, requestId }) {
      const cells = Object.fromEntries(Object.entries(values ?? {}).filter(([, value]) => value !== null));
      const row = data.createRow({ requestId, databaseId, title, cells });
      return { id: row.id, version: row.version };
    },
  };
}

// The screen operations (workspace.get / workspace.edit) that only Plus has. Comments are shared with other people,
// so a page kept on this PC has none.
export const PLUS_ONLY_SCREEN = new Set(['storageUsage', 'listPeople', 'pageSharing', 'deleteAttachment', 'restoreAttachment',
  'addComment', 'listComments', 'resolveComment']);

/** One workspace.get / workspace.edit action on the pages kept on this PC, answered like the Plus relay. */
export function localScreen(data, operation, input) {
  if (operation === 'capabilities') return { groupBy: true, subItems: true, viewDelete: true };
  if (operation === 'getPage') {
    const { snapshot: _snapshot, vector: _vector, ...page } = data.getPage(input);
    return page;
  }
  if (operation === 'getAttachment') return data.getAttachment({ id: input.id });
  if (typeof data[operation] !== 'function') throw new WorkspaceError('INVALID', 'Unknown operation');
  return data[operation](input);
}
