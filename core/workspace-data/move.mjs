import { createHash, randomUUID } from 'node:crypto';
import * as Y from 'yjs';
import { blocksOf, createPageDocument, insertBlock, snapshotOf } from './document.mjs';
import { typeEnvironment } from '../workspace-data-core/database.mjs';
import { fromBase64, isId, isObject, toBase64, unique, WorkspaceError } from '../workspace-data-core/validation.mjs';

/**
 * Moving pages between this PC and the personal workspace on Plus, with their subpages, databases (rows included) and
 * attachments. The original is not kept: the pages are written whole to the other place first, and only then taken
 * away from where they were (into that place's 7-day trash), so a move that stops part way leaves every page where it
 * was. Links to pages that stay behind (relations, links to pages, files of other pages) are cut and listed.
 *
 * local  — an open store (openWorkspaceStore in index.mjs)
 * remote — (operation, input) => Promise, the Plus relay's run (core/plus/workspace-pages.mjs) for the personal workspace
 *
 * Each move is recorded under its request ID (the store's workspace_moves), so running it again finishes the same move
 * instead of making another copy; a move given up (abandon) is refused when run again (MOVE_ABANDONED).
 */

// The most pages one move picks, and the most pages (subpages and rows included) one move carries
export const MOVE_ROOT_LIMIT = 50;
export const MOVE_PAGE_LIMIT = 1_000;
export const REUSED = 'Request ID was used with different input';
const CHANGED = 'Pages changed while they were being moved. Try the move again.';
const RUNNING = 'Another move is running. Wait for it to finish.';
const UNFINISHED = 'An earlier move of these pages has not finished. Run that move again to finish it.';
const STOPPED = 'The move was stopped. Nothing was moved.';
const ABANDONED = 'This move was given up. Start a new move with a new request ID.';
const COPIED = 'An earlier move already copied some of these pages to this PC, and they are still on Plus. Delete one of the two copies first.';
const LEFT = 'An earlier move of these pages left part of a copy on Plus. Delete that copy on Plus first.';
// Columns that only hold values (written with the row) and columns whose value is worked out (never written)
const PLAIN = new Set(['text', 'number', 'select', 'multi_select', 'date', 'person', 'boolean', 'url', 'email', 'phone', 'file',
  'created_time', 'updated_time', 'created_by', 'updated_by']);
const CALCULATED = new Set(['formula', 'rollup', 'created_time', 'updated_time', 'created_by', 'updated_by']);
const LINKS = { childPage: 'pageId', databaseView: 'databaseId', image: 'attachmentId', file: 'attachmentId' };
const gone = error => error?.code === 'NOT_FOUND';
// A workspace whose contract ended can be read but not changed; Plus removes it when the grace period ends
const readOnly = error => error?.code === 'READ_ONLY' || error?.message === 'workspace_read_only';
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

/** A request ID of its own for one step of a move, the same every time for the same step (so Plus counts a resend once) */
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

/** The top of each moved subtree must be a page or a database of its own (a row or a database inside a page moves with its page) */
function checkRoots(pageIds) {
  if (!Array.isArray(pageIds) || pageIds.length < 1 || pageIds.length > MOVE_ROOT_LIMIT || !pageIds.every(isId) || !unique(pageIds)) {
    throw new WorkspaceError('INVALID', 'Invalid pages to move');
  }
}
const notMovable = () => new WorkspaceError('INVALID', 'Move a page or a full-page database (rows and inline databases move with their page)');
const tooMany = () => new WorkspaceError('INVALID', 'Too many pages to move at once (at most ' + MOVE_PAGE_LIMIT + ' with their subpages and rows)');

/**
 * A move that still has pages in both places and can be run again to finish (copied but not yet taken away, or part of a
 * copy not yet taken back). A move given up is 'abandoned' and never runs again.
 */
export const unfinished = record => record.state === 'written'
  || (record.state !== 'done' && record.state !== 'abandoned' && Boolean(record.planned?.length));

/**
 * Reads and writes page bundles on Plus, one operation at a time (Plus takes no whole bundle).
 * pageLimit — the most pages (subpages and rows included) one read carries
 */
export function plusSide({ remote, clock = () => new Date(), pageLimit = MOVE_PAGE_LIMIT }) {
  // send is remote, or remote that first sees whether the move was stopped (only before the pages are taken away)
  async function plusTree(pageIds, send) {
    const tree = await send('listPages', {});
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
      for (let n = 0; n < queue.length; n++) {
        queue.push(...(children.get(queue[n].id) ?? []));
        if (picked.length + queue.length > pageLimit) throw tooMany();
      }
      picked.push(...queue);
    }
    return { byId, picked };
  }

  /** The moved pages as read from Plus, in the bundle form an import takes (attachments only with withBytes) */
  async function plusBundle(pageIds, { withBytes, send = remote, progress = () => {} }) {
    const { byId, picked } = await plusTree(pageIds, send);
    const inSet = new Set(picked.map(page => page.id));
    const now = clock().toISOString();
    const blocksOfPage = new Map();
    for (const page of picked) {
      blocksOfPage.set(page.id, (await send('getPage', { id: page.id })).blocks ?? []);
      progress(blocksOfPage.size, picked.length);
    }
    const inlineIn = (parentId, id) => (blocksOfPage.get(parentId) ?? []).some(block =>
      block.type === 'databaseView' && block.attrs?.databaseId === id && block.attrs?.display === 'inline');
    for (const id of pageIds) {
      const page = byId.get(id);
      if (page.kind !== 'database' || !page.parentId) continue;
      const parentBlocks = blocksOfPage.get(page.parentId) ?? (await send('getPage', { id: page.parentId })).blocks ?? [];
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
        const { id, properties, views } = await send('getDatabase', { id: page.id });
        databases.push({ id, properties, views });
      }
    }
    const definitions = new Map(databases.map(database => [database.id, database]));
    for (const page of picked) {
      if (page.kind !== 'row') continue;
      const row = await send('getRow', { id: page.id, databaseId: page.parentId });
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
    for (const [id, pageIdsOf] of withBytes ? wanted : []) {
      for (const pageId of pageIdsOf) {
        try {
          const item = await send('getAttachment', { id, pageId });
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
    const revisions = Object.fromEntries(picked.map(page => [page.id, page.revision]));
    return { bundle: { format: 'pleiad-workspace', version: 1, pages, databases, rows, comments: [], attachments, externalIds: [] },
      revisions, attachmentCount: wanted.size, inSet };
  }

  /**
   * Takes away what a stopped move wrote to Plus. A workspace that became read-only meanwhile (its contract ended) keeps
   * that part until Plus removes the workspace; the pages on this PC never left, so the move still counts as given up.
   * Returns the ids left on Plus that way (left) and Plus's refusal (refused).
   */
  async function removeFromPlus(ids, key) {
    const left = [];
    let refused = null;
    for (const id of ids) {
      try {
        const page = await remote('getPage', { id });
        await remote('deletePage', { id, ifRevision: page.revision, requestId: derivedId(key, 'remove:' + id) });
      } catch (error) {
        if (readOnly(error)) { left.push(id); refused ??= error; }
        else if (!gone(error)) throw error;
      }
    }
    return { left, refused };
  }

  /** Writes a cut bundle to Plus under the ids picked for it. Rows and attachments get the ids Plus gives them. */
  async function writeToPlus(bundle, ids, key, send, progress) {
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
    // How far the copy is: one step for each page and each attachment
    const total = bundle.pages.length + bundle.attachments.length;
    let done = 0;
    async function save(databaseId, step, views) {
      const id = ids.get(databaseId);
      const mine = new Map(staged.get(databaseId).map(property => [property.id, onPlus(property)]));
      const current = await send('getDatabase', { id });
      const known = new Set(current.properties.map(property => property.id));
      const properties = [...current.properties.map(property => mine.get(property.id) ?? clean(property)),
        ...[...mine.values()].filter(property => !known.has(property.id))];
      await send('saveDatabase', { id, properties, views: views ?? current.views, ifRevision: current.revision,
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
        rowIds.set(page.id, (await send('createRow', { databaseId: parentId, title: page.title, cells, requestId })).id);
      } else if (page.kind === 'database') {
        const id = ids.get(page.id);
        await send('createDatabase', { id, parentId, title: page.title, inline: page.inline, requestId });
        // The columns that only hold values go first, so the rows can be written with them
        staged.set(page.id, definitions.get(page.id).properties.filter(property => PLAIN.has(property.kind)));
        if (staged.get(page.id).length) await save(page.id, 'columns');
      } else {
        await send('createPage', { id: ids.get(page.id), parentId, title: page.title, requestId });
      }
      progress(++done, total);
    }
    for (const item of bundle.attachments) {
      const added = await send('addAttachment', { pageId: newId(item.pageId), name: item.name, mediaType: item.mediaType,
        bytes: item.bytes, requestId: derivedId(key, 'attachment:' + item.id) });
      attachmentIds.set(item.id, added.id);
      progress(++done, total);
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
      const { version } = await send('getRow', { id, databaseId });
      await send('updateRow', { id, databaseId, cells, ifVersion: version, requestId: derivedId(key, 'cells:' + row.id) });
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
      await send('editBlocks', { id: newId(page.id), edits: blocks.map(block => ({ type: 'insert', block: remap(block) })) });
    }
    return { pageIds: Object.fromEntries([...[...ids].filter(([id]) => !rows.has(id)), ...rowIds]) };
  }

  return { plusBundle, removeFromPlus, writeToPlus };
}

/**
 * running — the request IDs of the moves going on now, shared by every mover of one data folder: one move at a time,
 * so two moves never copy the same pages twice
 */
export function createPageMover({ local, remote, clock = () => new Date(), running = new Set() }) {
  const moves = local.transfer.moves;
  const { plusBundle, removeFromPlus, writeToPlus } = plusSide({ remote, clock });

  // ---- this PC ----
  // Whether a page is on this PC (not in its trash)
  const here = id => {
    if (!isId(id)) return false;
    try { local.transfer.page(id); return true; } catch (error) { if (gone(error)) return false; throw error; }
  };
  // A page and the pages above it
  const above = id => {
    const ids = [];
    for (let at = id; at !== null; at = local.transfer.page(at).parentId) ids.push(at);
    return ids;
  };
  // Whether two sets of pages on this PC share a page with their subpages
  const overlap = (ours, theirs) => {
    const up = new Set(ours.flatMap(above));
    return theirs.some(id => up.has(id) || above(id).some(at => ours.includes(at)));
  };

  function localBundle(pageIds) {
    for (const id of pageIds) {
      const page = local.transfer.page(id);
      if (page.kind === 'row' || page.inline) throw notMovable();
      for (let parent = page.parentId; parent !== null; parent = local.transfer.page(parent).parentId) {
        if (pageIds.includes(parent)) throw new WorkspaceError('INVALID', 'A page to move is inside another page to move');
      }
    }
    const bundle = local.exportWorkspace({ pageIds });
    if (bundle.pages.length > MOVE_PAGE_LIMIT) throw tooMany();
    return bundle;
  }
  // What the moved pages are now, to see that nothing was written to them while they were being copied
  const localStamp = pageIds => {
    const { attachments: _attachments, ...rest } = local.exportWorkspace({ pageIds });
    return digest(rest);
  };

  function recorded(requestId, to, pageIds) {
    const record = moves.get(requestId);
    // A move given up put its pages back; running it again could count a copy that is no longer there as moved
    if (record?.state === 'abandoned') throw new WorkspaceError('MOVE_ABANDONED', ABANDONED);
    if (record && (record.to !== to || digest([...record.pageIds].sort()) !== digest([...pageIds].sort()))) {
      throw new WorkspaceError('CONFLICT', REUSED);
    }
    // While an earlier move still has pages in both places, another one could copy them a second time. Only that move
    // itself may run (to finish); a move that ended (done) only answers again
    if (record?.state !== 'done' && !(record && unfinished(record))
      && moves.list().some(other => other.id !== requestId && unfinished(other))) {
      throw new WorkspaceError('CONFLICT', UNFINISHED);
    }
    return record;
  }

  /**
   * An earlier move of the same pages to Plus that stopped while Plus could not be changed left part of its copy there.
   * Moving the pages again would make a second copy, so that one has to be deleted first. Asked of Plus itself: what was
   * deleted there since is dropped from the record.
   */
  async function leftByEarlier(requestId, pageIds, send) {
    for (const { id: otherId, ...other } of moves.list()) {
      if (otherId === requestId || other.to !== 'plus' || !other.leftOnPlus?.length) continue;
      const originals = other.pageIds.filter(here);
      if (!originals.length || !overlap(pageIds, originals)) continue;
      const still = [];
      for (const id of other.leftOnPlus) {
        try { await send('getPage', { id }); still.push(id); } catch (error) { if (!gone(error)) throw error; }
      }
      if (still.length !== other.leftOnPlus.length) {
        const { leftOnPlus: _left, ...rest } = other;
        moves.put(otherId, { ...rest, ...(still.length && { leftOnPlus: still }) });
      }
      if (still.length) throw new WorkspaceError('CONFLICT', LEFT);
    }
  }

  async function toPlus(requestId, pageIds, { send, progress, checkpoint, unstoppable }) {
    let record = recorded(requestId, 'plus', pageIds);
    if (record?.state === 'done') return record.result;
    if (!record) await leftByEarlier(requestId, pageIds, send);
    // A run that stopped before taking the pages away from this PC may have left part of a copy on Plus (planned: it did
    // not get to take it back; leftOnPlus: Plus could not be changed then). Take it away first, and write nothing more
    // while that is not done (else the next run would leave two copies)
    const stale = [...(record?.planned ?? []), ...(record?.leftOnPlus ?? [])];
    if (stale.length) {
      const { left, refused } = await removeFromPlus(stale, requestId + ':' + record.attempt);
      const { leftOnPlus: _left, ...rest } = record;
      record = { ...rest, planned: [], ...(left.length && { leftOnPlus: left }) };
      moves.put(requestId, record);
      if (refused) throw refused;
    }
    const attempt = (record?.attempt ?? 0) + 1;
    const key = requestId + ':' + attempt;
    const { bundle, cut } = cutBundle(localBundle(pageIds), 'plus');
    const before = localStamp(pageIds);
    const ids = new Map(bundle.pages.filter(page => page.kind !== 'row').map(page => [page.id, randomUUID()]));
    const planned = bundle.pages.filter(page => page.parentId === null).map(page => ids.get(page.id));
    moves.put(requestId, { to: 'plus', pageIds, state: 'running', attempt, planned });
    try {
      const written = await writeToPlus(bundle, ids, key, send, progress);
      // The last moment the move can still be stopped: from here the pages leave this PC in one transaction
      checkpoint();
      unstoppable();
      return local.transfer.transaction(() => {
        if (localStamp(pageIds) !== before) throw new WorkspaceError('CONFLICT', CHANGED);
        const moved = new Set(bundle.databases.map(database => database.id));
        for (const { id } of local.listDatabases()) {
          if (moved.has(id)) continue;
          const cutIds = local.transfer.database(id).properties
            .filter(property => property.kind === 'relation' && !property.unavailable && moved.has(property.databaseId)).map(property => property.id);
          if (cutIds.length) local.transfer.cutRelations(id, cutIds);
        }
        for (const id of pageIds) local.transfer.deleteSubtree(id);
        const result = { to: 'plus', rootIds: planned, pageIds: written.pageIds, cut, comments: bundle.comments.length };
        moves.put(requestId, { to: 'plus', pageIds, state: 'done', attempt, planned: [], result });
        return result;
      });
    } catch (error) {
      try {
        const { left } = await removeFromPlus(planned, key);
        moves.put(requestId, { to: 'plus', pageIds, state: 'failed', attempt, planned: [], ...(left.length && { leftOnPlus: left }) });
      } catch { /* left in the record: the next run takes it away before writing again */ }
      throw error;
    }
  }

  async function removeMovedFromPlus(requestId, record) {
    const kept = [];
    let keptReadOnly = false;
    let failure;
    for (const { id, revision } of record.plusRoots) {
      try { await remote('deletePage', { id, ifRevision: revision, requestId: derivedId(requestId, 'delete:' + id) }); }
      catch (error) {
        if (gone(error)) continue;
        if (readOnly(error)) { kept.push(id); keptReadOnly = true; }
        // Changed on Plus after it was copied: both copies are kept, nothing is lost
        else if (error?.code === 'CONFLICT') kept.push(id);
        else failure ??= error;
      }
    }
    if (failure) {
      throw new WorkspaceError('MOVE_INCOMPLETE', 'The pages were copied to this PC but are still on Plus (' + (failure.message ?? failure.code)
        + '). Run the same move again to finish.');
    }
    const result = { ...record.result, ...(kept.length && { keptOnPlus: kept }), ...(keptReadOnly && { readOnly: true }) };
    moves.put(requestId, { ...record, state: 'done', result });
    return result;
  }

  async function toPc(requestId, pageIds, { send, progress, checkpoint, unstoppable }) {
    const record = recorded(requestId, 'pc', pageIds);
    if (record?.state === 'done') return record.result;
    if (record?.state === 'written') {
      // The copy is already here: only taking the pages from Plus is left, and that cannot be stopped
      unstoppable();
      return removeMovedFromPlus(requestId, record);
    }
    const read = await plusBundle(pageIds, { withBytes: true, send, progress });
    // Pages that an earlier move already copied here and Plus kept (it could not change them, or they changed there after
    // the copy), while that copy is still here: copying them again would leave them twice on this PC
    const copied = new Set();
    for (const other of moves.list()) {
      if (other.id === requestId || other.to !== 'pc' || !other.result?.keptOnPlus?.length) continue;
      if (other.result.keptOnPlus.some(id => here(other.result.pageIds?.[id]))) for (const id of other.plusIds ?? []) copied.add(id);
    }
    if ([...read.inSet].some(id => copied.has(id))) throw new WorkspaceError('CONFLICT', COPIED);
    const { bundle, cut } = cutBundle(read.bundle, 'pc');
    const again = await send('listPages', {});
    if (again.some(page => read.inSet.has(page.id) && page.revision !== read.revisions[page.id])
      || again.filter(page => read.inSet.has(page.id)).length !== read.inSet.size) {
      throw new WorkspaceError('CONFLICT', CHANGED);
    }
    // The last moment the move can still be stopped: the copy is written here in one transaction, then the pages leave Plus
    checkpoint();
    unstoppable();
    const written = local.transfer.transaction(() => {
      const imported = local.importWorkspace({ bundle, requestId: derivedId(requestId, 'import') });
      const result = { to: 'pc', rootIds: imported.rootIds, pageIds: imported.pageIds, cut, comments: null };
      const next = { to: 'pc', pageIds, state: 'written', plusIds: [...read.inSet],
        plusRoots: pageIds.map(id => ({ id, revision: read.revisions[id] })), result };
      moves.put(requestId, next);
      return next;
    });
    return removeMovedFromPlus(requestId, written);
  }

  return {
    /** What a move would carry and cut, for the approval card (reads only) */
    async plan({ pageIds, to }) {
      checkRoots(pageIds);
      if (to === 'plus') {
        const { bundle, cut } = cutBundle(localBundle(pageIds), 'plus');
        const bytes = bundle.attachments.reduce((sum, item) => sum + fromBase64(item.bytes).length, 0);
        let remainingBytes = null;
        try { ({ remainingBytes } = await remote('storageUsage', {})); } catch { /* the card shows no capacity line */ }
        return { to, pages: bundle.pages.length, databases: bundle.databases.length, rows: bundle.rows.length,
          attachments: bundle.attachments.length, attachmentBytes: bytes, comments: bundle.comments.length, cut,
          overCapacity: remainingBytes !== null && bytes > remainingBytes };
      }
      if (to !== 'pc') throw new WorkspaceError('INVALID', 'Invalid place');
      const read = await plusBundle(pageIds, { withBytes: false });
      const { bundle, cut } = cutBundle({ ...read.bundle, attachments: [] }, 'pc');
      return { to, pages: bundle.pages.length, databases: bundle.databases.length, rows: bundle.rows.length,
        attachments: read.attachmentCount, attachmentBytes: null, comments: null,
        cut: cut.filter(entry => !(entry.kind === 'block' && ['image', 'file'].includes(entry.block))), overCapacity: false };
    },
    /**
     * Moves the pages; running it again with the same request ID finishes the same move (a move given up does not run
     * again: MOVE_ABANDONED).
     * signal stops it while nothing has left the first place yet (it then ends with STOPPED and every page is where it was).
     * progress(done, total) says how far the copy is.
     */
    async move({ pageIds, to, requestId, signal, progress = () => {}, unstoppable = () => {} }) {
      checkRoots(pageIds);
      if (!isId(requestId)) throw new WorkspaceError('INVALID', 'Invalid request ID');
      if (to !== 'plus' && to !== 'pc') throw new WorkspaceError('INVALID', 'Invalid place');
      if (running.size) throw new WorkspaceError('CONFLICT', RUNNING);
      running.add(requestId);
      const checkpoint = () => { if (signal?.aborted) throw new WorkspaceError('STOPPED', STOPPED); };
      const send = async (operation, input) => { checkpoint(); return remote(operation, input); };
      const steps = { send, progress, checkpoint, unstoppable };
      try { return to === 'plus' ? await toPlus(requestId, pageIds, steps) : await toPc(requestId, pageIds, steps); }
      finally { running.delete(requestId); }
    },
    /** The moves that still have pages in both places (run them again to finish, or give them up) */
    pending() {
      return moves.list().filter(unfinished).map(({ id, to, pageIds, state }) => ({ requestId: id, to, pageIds, state }));
    },
    /**
     * The moves that ended with a page in both places, while its copy on this PC is still here: Plus kept the page
     * (it could not change it, or it changed there after the copy) or kept part of a copy it could not take back.
     * onPlus — the ids on Plus, onPc — the ids on this PC. Read from this PC only: a copy deleted on Plus is still listed.
     */
    kept() {
      const list = [];
      for (const { id: requestId, to, state, pageIds, result, leftOnPlus } of moves.list()) {
        if (to === 'pc' && result?.keptOnPlus?.length) {
          const pairs = result.keptOnPlus.map(id => [id, result.pageIds?.[id]]).filter(([, copy]) => here(copy));
          if (pairs.length) {
            list.push({ requestId, to, state, onPlus: pairs.map(([id]) => id), onPc: pairs.map(([, copy]) => copy),
              ...(result.readOnly && { readOnly: true }) });
          }
        } else if (to === 'plus' && leftOnPlus?.length) {
          const onPc = pageIds.filter(here);
          if (onPc.length) list.push({ requestId, to, state, onPlus: leftOnPlus, onPc, readOnly: true });
        }
      }
      return list;
    },
    /**
     * Gives up a move that stopped part way, putting every page back where it was before the move: the part copied to
     * Plus is taken away from Plus, or the copy written to this PC is taken away from this PC (into its trash).
     * A page that already left Plus keeps its copy on this PC (else it would be left in neither place); keptOnPc lists them.
     * What Plus could not take back (it could not be changed) is listed in leftOnPlus. The move is then 'abandoned' and its
     * request ID does not run again.
     */
    async abandon(requestId) {
      const record = moves.get(requestId);
      if (!record || !unfinished(record)) throw new WorkspaceError('NOT_FOUND', 'No unfinished move with this request ID');
      if (running.size) throw new WorkspaceError('CONFLICT', RUNNING);
      running.add(requestId);
      try {
        const keptOnPc = [];
        const leftOnPlus = [...(record.leftOnPlus ?? [])];
        if (record.to === 'plus') leftOnPlus.push(...(await removeFromPlus(record.planned, requestId + ':' + record.attempt)).left);
        else {
          // Asked of Plus itself, not of the record: a run that ended without a word may have taken some away already
          const left = new Set();
          for (const { id } of record.plusRoots) {
            try { await remote('getPage', { id }); } catch (error) { if (gone(error)) left.add(id); else throw error; }
          }
          local.transfer.transaction(() => {
            for (const { id } of record.plusRoots) {
              const copy = record.result.pageIds[id];
              if (left.has(id)) { keptOnPc.push(copy); continue; }
              try { local.transfer.deleteSubtree(copy); } catch (error) { if (!gone(error)) throw error; }
            }
          });
        }
        const given = { ...(keptOnPc.length && { keptOnPc }), ...(leftOnPlus.length && { leftOnPlus }) };
        moves.put(requestId, { ...record, state: 'abandoned', planned: [], ...given });
        return { requestId, state: 'abandoned', ...given };
      } finally { running.delete(requestId); }
    },
  };
}
