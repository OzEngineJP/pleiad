import { createHash } from 'node:crypto';
import * as Y from 'yjs';
import { blocksOf, createPageDocument, insertBlock, snapshotOf } from './document.mjs';
import { typeEnvironment } from '../workspace-data-core/database.mjs';
import { fromBase64, isObject, toBase64, WorkspaceError } from '../workspace-data-core/validation.mjs';

/**
 * Carrying pages between places (core/place/pages.mjs): what of a page bundle can go to the other place (cutBundle),
 * and reading and writing a bundle on Plus, which takes no whole bundle (plusSide).
 */

export const REUSED = 'Request ID was used with different input';

// Columns that only hold values (written with the row) and columns whose value is worked out (never written)
const PLAIN = new Set(['text', 'number', 'select', 'multi_select', 'date', 'person', 'boolean', 'url', 'email', 'phone', 'file',
  'created_time', 'updated_time', 'created_by', 'updated_by']);
const CALCULATED = new Set(['formula', 'rollup', 'created_time', 'updated_time', 'created_by', 'updated_by']);
const LINKS = { childPage: 'pageId', databaseView: 'databaseId', image: 'attachmentId', file: 'attachmentId' };
const gone = error => error?.code === 'NOT_FOUND';

/** A request ID of its own for one step of a copy, the same every time for the same step (so Plus counts a resend once) */
export function derivedId(requestId, label) {
  const hex = createHash('sha256').update(requestId + ':' + label).digest('hex');
  const variant = (8 | (parseInt(hex[16], 16) & 3)).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function* nested(blocks) {
  for (const block of blocks) { yield block; yield* nested(block.content ?? []); }
}

/** A page body without the blocks that point at what does not come along; says which kinds of block it took out */
function pruneBlocks(snapshot, outside) {
  const doc = createPageDocument(fromBase64(snapshot));
  const removed = [];
  const visit = parent => {
    const items = parent.toArray();
    for (let i = items.length - 1; i >= 0; i--) {
      const element = items[i];
      if (!(element instanceof Y.XmlElement)) continue;
      const key = LINKS[element.nodeName];
      const target = key && element.getAttribute(key);
      if (target && outside(element.nodeName, target)) { parent.delete(i, 1); removed.push(element.nodeName); }
      else visit(element);
    }
  };
  try {
    doc.transact(() => visit(doc.getXmlFragment('default')));
    return { snapshot: removed.length ? toBase64(snapshotOf(doc)) : snapshot, removed };
  } finally { doc.destroy(); }
}

/** A view without the columns that were taken away (a board or calendar on a removed column becomes a table) */
function cleanView(view, dropped) {
  if (!dropped.size) return view;
  const keep = id => !dropped.has(id);
  const settings = { ...view.settings };
  let kind = view.kind;
  if (settings.filters) settings.filters = settings.filters.filter(entry => keep(entry.propertyId));
  if (settings.sorts) settings.sorts = settings.sorts.filter(entry => keep(entry.propertyId));
  if (settings.columns) settings.columns = settings.columns.filter(keep);
  if (settings.columnWidths) settings.columnWidths = Object.fromEntries(Object.entries(settings.columnWidths).filter(([id]) => keep(id)));
  for (const key of ['groupBy', 'subItems']) if (settings[key] !== undefined && !keep(settings[key])) delete settings[key];
  if (settings.propertyId !== undefined && !keep(settings.propertyId)) {
    delete settings.propertyId;
    if (kind === 'board' || kind === 'calendar') kind = 'table';
  }
  return { ...view, kind, settings };
}

/**
 * The part of a bundle (transfer.mjs) that can go to the other place, and what had to be cut from it.
 * To Plus a relation to a database that stays behind is taken out with the columns that read it (Plus keeps no relation
 * to a database it does not have); to this PC it stays as a column that can no longer be followed, as an import keeps it.
 */
export function cutBundle(bundle, to) {
  const titles = new Map(bundle.pages.map(page => [page.id, page.title]));
  const databases = new Set(bundle.databases.map(database => database.id));
  const rows = new Set(bundle.rows.map(row => row.id));
  const attachments = new Set(bundle.attachments.map(item => item.id));
  const cut = [];
  const externalIds = new Set(bundle.externalIds ?? []);
  const outside = (type, id) => type === 'childPage' ? !titles.has(id) : type === 'databaseView' ? !databases.has(id) : !attachments.has(id);
  const pages = bundle.pages.map(page => {
    const { snapshot, removed } = pruneBlocks(page.snapshot, outside);
    for (const block of removed) cut.push({ kind: 'block', pageId: page.id, page: page.title, block });
    return { ...page, snapshot };
  });
  const dropped = new Map(bundle.databases.map(database => [database.id, new Set()]));
  for (const database of bundle.databases) {
    for (const property of database.properties) {
      if (property.kind !== 'relation' || databases.has(property.databaseId)) continue;
      cut.push({ kind: 'relation', databaseId: database.id, database: titles.get(database.id), property: property.name });
      if (to === 'plus') dropped.get(database.id).add(property.id);
      else externalIds.add(property.databaseId);
    }
  }
  if (to === 'plus') {
    // A rollup or formula that reads a removed column goes too, and whatever reads that, until nothing more breaks
    for (let more = true; more;) {
      more = false;
      const trimmed = new Map(bundle.databases.map(database => [database.id,
        { ...database, properties: database.properties.filter(property => !dropped.get(database.id).has(property.id)) }]));
      const describe = typeEnvironment(id => trimmed.get(id));
      for (const database of trimmed.values()) {
        for (const property of database.properties) {
          if (property.kind !== 'formula' && property.kind !== 'rollup') continue;
          try { describe(database, property.id); } catch {
            dropped.get(database.id).add(property.id);
            cut.push({ kind: 'column', databaseId: database.id, database: titles.get(database.id), property: property.name });
            more = true;
          }
        }
      }
    }
  }
  const definitions = bundle.databases.map(database => {
    const removed = dropped.get(database.id);
    return { ...database, properties: database.properties.filter(property => !removed.has(property.id)),
      views: database.views.map(view => cleanView(view, removed)) };
  });
  const byId = new Map(definitions.map(database => [database.id, database]));
  const cutRows = bundle.rows.map(row => {
    const definition = byId.get(row.databaseId);
    const cells = {};
    for (const [id, value] of Object.entries(row.cells)) {
      const property = definition.properties.find(entry => entry.id === id);
      if (!property || CALCULATED.has(property.kind)) continue;
      if (property.kind === 'file' && Array.isArray(value)) cells[id] = value.filter(target => attachments.has(target));
      else if (property.kind === 'relation' && Array.isArray(value)) {
        for (const target of value) if (!rows.has(target)) externalIds.add(target);
        cells[id] = to === 'plus' ? value.filter(target => rows.has(target)) : value;
      } else cells[id] = value;
    }
    return { ...row, cells };
  });
  for (const id of [...externalIds]) if (titles.has(id) || attachments.has(id)) externalIds.delete(id);
  return { bundle: { ...bundle, pages, databases: definitions, rows: cutRows, externalIds: [...externalIds] }, cut };
}

const notMovable = () => new WorkspaceError('INVALID', 'Move a page or a full-page database (rows and inline databases move with their page)');

/**
 * Reads and writes page bundles on Plus, one operation at a time (Plus takes no whole bundle).
 * remote — (operation, input) => Promise, the Plus relay's run (core/plus/workspace-pages.mjs) for the personal workspace
 */
export function plusSide({ remote }) {
  async function plusTree(pageIds) {
    const tree = await remote('listPages', {});
    const byId = new Map(tree.map(page => [page.id, page]));
    const children = new Map();
    for (const page of tree) {
      const parent = page.parentId ?? null;
      if (!children.has(parent)) children.set(parent, []);
      children.get(parent).push(page);
    }
    const picked = [];
    for (const id of pageIds) {
      const page = byId.get(id);
      if (!page) throw new WorkspaceError('NOT_FOUND', 'Page does not exist');
      if (page.kind === 'row') throw notMovable();
      for (let parent = page.parentId ?? null; parent !== null; parent = byId.get(parent)?.parentId ?? null) {
        if (pageIds.includes(parent)) throw new WorkspaceError('INVALID', 'A page to move is inside another page to move');
      }
      const queue = [page];
      for (let n = 0; n < queue.length; n++) queue.push(...(children.get(queue[n].id) ?? []));
      picked.push(...queue);
    }
    return { byId, picked };
  }

  /** The pages as read from Plus, in the bundle form an import takes */
  async function plusBundle(pageIds) {
    const { byId, picked } = await plusTree(pageIds);
    const now = new Date().toISOString();
    const blocksOfPage = new Map();
    for (const page of picked) blocksOfPage.set(page.id, (await remote('getPage', { id: page.id })).blocks ?? []);
    const inlineIn = (parentId, id) => (blocksOfPage.get(parentId) ?? []).some(block =>
      block.type === 'databaseView' && block.attrs?.databaseId === id && block.attrs?.display === 'inline');
    for (const id of pageIds) {
      const page = byId.get(id);
      if (page.kind !== 'database' || !page.parentId) continue;
      const parentBlocks = blocksOfPage.get(page.parentId) ?? (await remote('getPage', { id: page.parentId })).blocks ?? [];
      if (parentBlocks.some(block => block.type === 'databaseView' && block.attrs?.databaseId === id && block.attrs?.display === 'inline')) throw notMovable();
    }
    const databases = [];
    const rows = [];
    // Attachment → the pages that point at it. Plus gives a file only by the page that holds it, and another page can point at it too
    const wanted = new Map();
    const want = (id, pageId) => { wanted.set(id, (wanted.get(id) ?? new Set()).add(pageId)); };
    for (const page of picked) {
      for (const block of nested(blocksOfPage.get(page.id))) {
        if (['image', 'file'].includes(block.type) && block.attrs?.attachmentId) want(block.attrs.attachmentId, page.id);
      }
      if (page.kind === 'database') {
        const { id, properties, views } = await remote('getDatabase', { id: page.id });
        databases.push({ id, properties, views });
      }
    }
    const definitions = new Map(databases.map(database => [database.id, database]));
    for (const page of picked) {
      if (page.kind !== 'row') continue;
      const row = await remote('getRow', { id: page.id, databaseId: page.parentId });
      const definition = definitions.get(page.parentId);
      const cells = {};
      for (const property of definition.properties) {
        if (CALCULATED.has(property.kind)) continue;
        const value = isObject(row.cells) ? row.cells[property.id] : row.values?.[property.id]?.value;
        if (value == null || (isObject(row.values?.[property.id]) && row.values[property.id].error)) continue;
        cells[property.id] = value;
        if (property.kind === 'file' && Array.isArray(value)) {
          for (const id of value) if (typeof id === 'string') want(id, page.id);
        }
      }
      rows.push({ id: page.id, databaseId: page.parentId, version: row.version, cells });
    }
    const attachments = [];
    for (const [id, pageIdsOf] of wanted) {
      for (const pageId of pageIdsOf) {
        try {
          const item = await remote('getAttachment', { id, pageId });
          attachments.push({ id, pageId, name: item.name, mediaType: item.mediaType || 'application/octet-stream', bytes: item.bytes });
          break;
        } catch (error) { if (!gone(error)) throw error; }
      }
    }
    const pages = picked.map(page => {
      const doc = createPageDocument();
      try {
        for (const block of blocksOfPage.get(page.id)) {
          const { blockId, ...attrs } = block.attrs ?? {};
          insertBlock(doc, { ...block, attrs: typeof blockId === 'string' && !blockId.startsWith('legacy-') ? { ...attrs, blockId } : attrs });
        }
        const root = pageIds.includes(page.id);
        const parentId = root ? null : page.parentId;
        return { id: page.id, parentId, position: page.position ?? 0, title: page.title ?? '', kind: page.kind,
          inline: page.kind === 'database' && parentId !== null && inlineIn(parentId, page.id),
          createdAt: now, updatedAt: now, snapshot: toBase64(snapshotOf(doc)) };
      } finally { doc.destroy(); }
    });
    return { format: 'pleiad-workspace', version: 1, pages, databases, rows, comments: [], attachments, externalIds: [] };
  }

  /** Writes a cut bundle to Plus under the ids picked for it. Rows and attachments get the ids Plus gives them. */
  async function writeToPlus(bundle, ids, key) {
    const rowIds = new Map();
    const attachmentIds = new Map();
    const newId = id => ids.get(id) ?? rowIds.get(id);
    const definitions = new Map(bundle.databases.map(database => [database.id, database]));
    const rows = new Map(bundle.rows.map(row => [row.id, row]));
    // What Plus adds to a column when it reads it back, taken off before the column is saved again
    const clean = ({ position: _p, resultType: _r, dependencies: _d, unavailable: _u, ...property }) => property;
    // The columns of each database written to Plus so far (under this PC's ids), in the order they were added
    const staged = new Map();
    const onPlus = property => property.kind === 'relation' ? { ...property, databaseId: ids.get(property.databaseId) } : property;
    async function save(databaseId, step, views) {
      const id = ids.get(databaseId);
      const mine = new Map(staged.get(databaseId).map(property => [property.id, onPlus(property)]));
      const current = await remote('getDatabase', { id });
      const known = new Set(current.properties.map(property => property.id));
      const properties = [...current.properties.map(property => mine.get(property.id) ?? clean(property)),
        ...[...mine.values()].filter(property => !known.has(property.id))];
      await remote('saveDatabase', { id, properties, views: views ?? current.views, ifRevision: current.revision,
        requestId: derivedId(key, step + ':' + databaseId) });
    }
    for (const page of bundle.pages) {
      const parentId = page.parentId === null ? null : newId(page.parentId);
      const requestId = derivedId(key, 'page:' + page.id);
      if (page.kind === 'row') {
        const row = rows.get(page.id);
        const definition = definitions.get(row.databaseId);
        const cells = Object.fromEntries(Object.entries(row.cells).filter(([id]) =>
          !['relation', 'file'].includes(definition.properties.find(property => property.id === id)?.kind)));
        rowIds.set(page.id, (await remote('createRow', { databaseId: parentId, title: page.title, cells, requestId })).id);
      } else if (page.kind === 'database') {
        const id = ids.get(page.id);
        await remote('createDatabase', { id, parentId, title: page.title, inline: page.inline, requestId });
        // The columns that only hold values go first, so the rows can be written with them
        staged.set(page.id, definitions.get(page.id).properties.filter(property => PLAIN.has(property.kind)));
        if (staged.get(page.id).length) await save(page.id, 'columns');
      } else {
        await remote('createPage', { id: ids.get(page.id), parentId, title: page.title, requestId });
      }
    }
    for (const item of bundle.attachments) {
      const added = await remote('addAttachment', { pageId: newId(item.pageId), name: item.name, mediaType: item.mediaType,
        bytes: item.bytes, requestId: derivedId(key, 'attachment:' + item.id) });
      attachmentIds.set(item.id, added.id);
    }
    // The rest of each definition, now that every database and row is there: the relations (a two-way one also makes its
    // other side), then the columns worked out from them, then the views
    for (const database of bundle.databases) {
      const list = staged.get(database.id);
      const relations = database.properties.filter(property => property.kind === 'relation' && !list.some(entry => entry.id === property.id));
      if (!relations.length) continue;
      list.push(...relations);
      await save(database.id, 'relations');
    }
    // A rollup can read a worked-out column of another database, so these go in rounds: each round adds the ones whose
    // columns are all on Plus already (whatever is left after that is saved anyway, and Plus says what is wrong)
    const pending = new Map(bundle.databases.map(database => [database.id,
      database.properties.filter(property => property.kind === 'formula' || property.kind === 'rollup')]));
    for (let round = 1; [...pending.values()].some(list => list.length); round++) {
      let added = false;
      for (const database of bundle.databases) {
        const waiting = pending.get(database.id);
        if (!waiting.length) continue;
        const known = new Map([...staged].map(([id, properties]) => [id, { ...definitions.get(id), properties }]));
        known.set(database.id, { ...database, properties: [...staged.get(database.id), ...waiting] });
        const describe = typeEnvironment(id => known.get(id));
        const ready = waiting.filter(property => { try { describe(known.get(database.id), property.id); return true; } catch { return false; } });
        if (!ready.length) continue;
        staged.get(database.id).push(...ready);
        pending.set(database.id, waiting.filter(property => !ready.includes(property)));
        await save(database.id, 'calculated' + round);
        added = true;
      }
      if (added) continue;
      for (const [id, waiting] of pending) {
        if (!waiting.length) continue;
        staged.get(id).push(...waiting);
        pending.set(id, []);
        await save(id, 'calculated' + round);
      }
    }
    for (const database of bundle.databases) {
      if (!database.views.length) continue;
      const relations = new Set(database.properties.filter(property => property.kind === 'relation').map(property => property.id));
      const row = target => rowIds.get(target) ?? target;
      const views = database.views.map(view => !view.settings?.filters ? view : { ...view, settings: { ...view.settings,
        filters: view.settings.filters.map(filter => !relations.has(filter.propertyId) || filter.value === undefined ? filter
          : { ...filter, value: Array.isArray(filter.value) ? filter.value.map(row) : row(filter.value) }) } });
      await save(database.id, 'views', views);
    }
    for (const row of bundle.rows) {
      const definition = definitions.get(row.databaseId);
      const cells = {};
      for (const property of definition.properties) {
        const value = row.cells[property.id];
        if (!Array.isArray(value) || !value.length) continue;
        // A two-way relation is written from one side; Plus fills in the other
        if (property.kind === 'relation' && !(property.pairedPropertyId && property.pairedPropertyId < property.id)) {
          cells[property.id] = value.map(target => rowIds.get(target)).filter(Boolean);
        }
        if (property.kind === 'file') cells[property.id] = value.map(target => attachmentIds.get(target)).filter(Boolean);
      }
      if (!Object.keys(cells).length) continue;
      const id = rowIds.get(row.id);
      const databaseId = ids.get(row.databaseId);
      const { version } = await remote('getRow', { id, databaseId });
      await remote('updateRow', { id, databaseId, cells, ifVersion: version, requestId: derivedId(key, 'cells:' + row.id) });
    }
    const remap = block => {
      const key = LINKS[block.type];
      const attrs = block.attrs && { ...block.attrs };
      if (key && attrs?.[key]) attrs[key] = (key === 'attachmentId' ? attachmentIds.get(attrs[key]) : newId(attrs[key])) ?? attrs[key];
      return { ...block, ...(attrs && { attrs }), ...(block.content && { content: block.content.map(remap) }) };
    };
    const inline = new Set(bundle.pages.filter(page => page.inline).map(page => page.id));
    for (const page of bundle.pages) {
      if (page.kind === 'database') continue;
      const doc = createPageDocument(fromBase64(page.snapshot));
      let blocks;
      try { blocks = blocksOf(doc, { includeEmptyText: true }); } finally { doc.destroy(); }
      // Plus places an inline database in its page itself
      blocks = blocks.filter(block => !(block.type === 'databaseView' && block.attrs?.display === 'inline' && inline.has(block.attrs.databaseId)));
      if (!blocks.length) continue;
      // 末尾へ足していく（Plus が置いたビューは本文の先頭に移ってから足されるので、番号で置くとビューの前に入る）
      await remote('editBlocks', { id: newId(page.id), edits: blocks.map(block => ({ type: 'insert', block: remap(block) })) });
    }
    return { pageIds: Object.fromEntries([...[...ids].filter(([id]) => !rows.has(id)), ...rowIds]) };
  }

  return { plusBundle, writeToPlus };
}
