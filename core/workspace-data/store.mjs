import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { transaction } from '../db.mjs';
import { openData } from '../data-schema.mjs';
import {
  applyPageUpdate, blockText, blocksOf, createPageDocument, deleteBlock, diffOf, duplicateBlock, editText, insertBlock,
  makeRange, moveBlock, resolveRange, setBlockAttributes, snapshotOf, stateVectorOf, validateDocument,
  formatText, ensureBlockIds,
} from './document.mjs';
import { field, normalizeProperty, normalizeView, projectView, rowCalculator, typeEnvironment, validateCells } from './database.mjs';
import { FORMULA_LIMITS, parseFormula } from './formula.mjs';
import { decode, encode, fromBase64, isId, isIndex, isObject, isText, requireValue, toBase64, unique } from './validation.mjs';
import { WORKSPACE_TRASH_SCHEMA } from './schema.mjs';

const digestOf = bytes => createHash('sha256').update(bytes).digest('hex');
const pageFields = 'id, parent_id AS parentId, position, title, kind, inline, generation, revision, created_at AS createdAt, updated_at AS updatedAt';
const rowFields = 'r.database_id AS databaseId, r.version, r.cells';
const attachmentFields = 'id, page_id AS pageId, name, media_type AS mediaType, digest, size';
const publicPage = ({ snapshot, inline, ...page }) => ({ ...page, inline: Boolean(inline) });
const conflict = (condition, message) => requireValue(condition, message, 'CONFLICT');
// How long a deleted page subtree can still be restored. There is no trash screen: this is the undo behind the "元に戻す" toast.
const TRASH_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

export function openWorkspaceData(dataDir, options) {
  const handle = openData(dataDir);
  try { return { ...workspaceData(handle.db, { ...options, dataDir }), close: handle.release }; }
  catch (error) { handle.release(); throw error; }
}

export function workspaceData(db, { dataDir, clock = () => new Date(), checkCapacity = () => {},
  formulaLimits: formulaLimitOverrides } = {}) {
  const formulaLimits = { ...FORMULA_LIMITS, ...formulaLimitOverrides };
  const timestamp = () => clock().toISOString();
  const statements = new Map();
  function query(sql) {
    if (!statements.has(sql)) statements.set(sql, db.prepare(sql));
    return statements.get(sql);
  }
  function page(id) {
    requireValue(isId(id), 'Invalid page ID');
    const row = query('SELECT ' + pageFields + ', snapshot FROM workspace_pages WHERE id = ?').get(id);
    requireValue(row, 'Page does not exist', 'NOT_FOUND');
    return row;
  }
  function database(id) {
    const row = query('SELECT * FROM workspace_databases WHERE id = ?').get(id);
    return row && { id: row.id, revision: row.revision, properties: decode(row.properties), views: decode(row.views) };
  }
  function needDatabase(id) {
    const result = database(id);
    requireValue(result, 'Database does not exist', 'NOT_FOUND');
    return result;
  }
  function unpackRow(row) {
    return { ...publicPage(row), cells: decode(row.cells) };
  }
  function getRow(id) {
    const row = query('SELECT ' + pageFields + ', ' + rowFields + ' FROM workspace_rows r JOIN workspace_pages p USING(id) WHERE p.id = ?').get(id);
    return row && unpackRow(row);
  }
  function needRow(id) {
    const row = getRow(id);
    requireValue(row, 'Row does not exist', 'NOT_FOUND');
    return row;
  }
  function relationTitles(definition, visibleRows, groups = [], groupBy) {
    const titles = new Map();
    function include(value) {
      for (const id of value ?? []) {
        if (!titles.has(id)) titles.set(id, needRow(id).title);
      }
    }
    for (const property of definition.properties) {
      if (property.kind !== 'relation') continue;
      for (const row of visibleRows) include(row.values[property.id]?.value);
      if (property.id === groupBy) for (const group of groups) include(group.value);
    }
    return Object.fromEntries(titles);
  }
  function children(parentId, { showInternal = true } = {}) {
    return query('SELECT ' + pageFields + ' FROM workspace_pages WHERE parent_id IS ?'
      + (showInternal ? '' : " AND inline = 0 AND kind <> 'row'") + ' ORDER BY position, id').all(parentId).map(publicPage);
  }
  function reorder(ids) {
    const update = query('UPDATE workspace_pages SET position = ? WHERE id = ? AND position <> ?');
    ids.forEach((id, index) => update.run(index, id, index));
  }
  function place(id, parentId, position) {
    const order = children(parentId).map(node => node.id).filter(other => other !== id);
    requireValue(position === undefined || (isIndex(position) && position <= order.length), 'Invalid tree position');
    order.splice(position ?? order.length, 0, id);
    reorder(order);
  }
  function indexText(pageId, blockId, source, text) {
    if (text) query('INSERT INTO workspace_search (page_id, block_id, source, text) VALUES (?, ?, ?, ?)').run(pageId, blockId, source, text);
  }
  function indexPage(id, doc) {
    const entry = page(id);
    query('DELETE FROM workspace_search WHERE page_id = ?').run(id);
    indexText(id, null, 'title', entry.title);
    blocksOf(doc).forEach(block => indexText(id, block.attrs.blockId ?? null, 'block', blockText(block)));
    const row = entry.kind === 'row' && getRow(id);
    if (row) {
      for (const property of needDatabase(row.databaseId).properties) {
        const value = row.cells[property.id];
        if (value == null) continue;
        const raw = property.options
          ? property.options.filter(option => [value].flat().includes(option.id)).map(option => option.label).join(' ')
          : property.kind === 'relation' ? '' : typeof value === 'object' ? (value.date ?? value.instant) : String(value);
        indexText(id, null, 'row', raw);
      }
    }
  }
  function withDocument(id, fn) {
    const entry = page(id);
    const doc = createPageDocument(entry.snapshot);
    try { return fn(doc, entry); }
    finally { doc.destroy(); }
  }
  function persistDocument(doc, entry) {
    validateDocument(doc);
    const snapshot = snapshotOf(doc);
    if (Buffer.from(entry.snapshot).equals(snapshot)) return publicPage(entry);
    checkCapacity({ operation: 'writeDocument', pageId: entry.id, bytes: snapshot.byteLength });
    query('UPDATE workspace_pages SET snapshot = ?, revision = revision + 1, updated_at = ? WHERE id = ?')
      .run(snapshot, timestamp(), entry.id);
    indexPage(entry.id, doc);
    return publicPage(page(entry.id));
  }
  function createPage({ id = randomUUID(), parentId = null, title = '', position }, kind = 'page', inline = false, snapshot) {
    requireValue(isId(id) && isText(title), 'Invalid page ID or title');
    conflict(!query('SELECT 1 FROM workspace_pages WHERE id = ?').get(id), 'Page already exists');
    if (parentId !== null) page(parentId);
    checkCapacity({ operation: 'createPage', pageId: id, kind });
    const now = timestamp();
    const doc = createPageDocument(snapshot);
    try {
      validateDocument(doc);
      const bytes = snapshotOf(doc);
      if (snapshot) checkCapacity({ operation: 'writeDocument', pageId: id, bytes: bytes.byteLength });
      query('INSERT INTO workspace_pages (id, parent_id, position, title, kind, inline, created_at, updated_at, snapshot) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, parentId, 0, title, kind, Number(inline), now, now, bytes);
      place(id, parentId, position);
      indexPage(id, doc);
      return publicPage(page(id));
    } finally { doc.destroy(); }
  }
  function once(requestId, operation, input, fn) {
    return transaction(db, () => {
      if (requestId === undefined) return fn();
      requireValue(isId(requestId), 'Invalid request ID');
      const fingerprint = digestOf(encode(input));
      const previous = query('SELECT operation, fingerprint, result FROM workspace_requests WHERE id = ?').get(requestId);
      if (previous) {
        conflict(previous.operation === operation && previous.fingerprint === fingerprint, 'Request ID was used with different input');
        return decode(previous.result);
      }
      const result = fn();
      query('INSERT INTO workspace_requests VALUES (?, ?, ?, ?)').run(requestId, operation, fingerprint, encode(result));
      return result;
    });
  }
  function renamePage(entry, title) {
    requireValue(isText(title), 'Invalid page title');
    if (entry.title === title) return;
    query('UPDATE workspace_pages SET title = ?, revision = revision + 1, updated_at = ? WHERE id = ?').run(title, timestamp(), entry.id);
    if (entry.kind === 'row') query('UPDATE workspace_rows SET version = version + 1 WHERE id = ?').run(entry.id);
    withDocument(entry.id, doc => indexPage(entry.id, doc));
  }
  function movePage(entry, parentId, position) {
    if (parentId !== null) page(parentId);
    let ancestor = parentId;
    while (ancestor !== null) {
      requireValue(ancestor !== entry.id, 'Page cannot be its own ancestor');
      ancestor = page(ancestor).parentId;
    }
    requireValue(entry.kind !== 'row' || entry.parentId === parentId, 'Row cannot move outside its database');
    requireValue(!entry.inline || entry.parentId === parentId, 'Inline database placement owns the parent');
    query('UPDATE workspace_pages SET parent_id = ?, revision = revision + 1, updated_at = ? WHERE id = ?')
      .run(parentId, timestamp(), entry.id);
    place(entry.id, parentId, position);
    if (entry.parentId !== parentId) reorder(children(entry.parentId).map(node => node.id));
  }
  function updateRelations(row, definition) {
    query('DELETE FROM workspace_relations WHERE source_row_id = ?').run(row.id);
    const add = query('INSERT INTO workspace_relations VALUES (?, ?, ?, ?)');
    for (const property of definition.properties) {
      if (property.kind === 'relation') {
        for (const target of row.cells[property.id] ?? []) add.run(row.id, property.id, target, property.databaseId);
      }
    }
  }
  function writeRow(row, cells, { bump = true, reindex = true } = {}) {
    query('UPDATE workspace_rows SET cells = ?, version = version + ? WHERE id = ?').run(encode(cells), Number(bump), row.id);
    if (bump) query('UPDATE workspace_pages SET updated_at = ? WHERE id = ?').run(timestamp(), row.id);
    updateRelations({ ...row, cells }, needDatabase(row.databaseId));
    if (reindex) withDocument(row.id, doc => indexPage(row.id, doc));
  }
  function rows(databaseId) {
    return query('SELECT ' + pageFields + ', ' + rowFields + ' FROM workspace_rows r JOIN workspace_pages p USING(id)'
      + ' WHERE r.database_id = ? ORDER BY position, id').all(databaseId).map(unpackRow);
  }
  function rowPosition(databaseId, beforeRowId, movingId) {
    const before = needRow(beforeRowId);
    requireValue(before.databaseId === databaseId && before.id !== movingId, 'Invalid insertion point');
    if (!movingId) return before.position;
    const moving = needRow(movingId);
    return before.position - Number(moving.position < before.position);
  }
  function deletePage(id) {
    const origin = page(id);
    const queue = [origin];
    const removed = new Set([origin.id]);
    for (let n = 0; n < queue.length; n++) {
      for (const child of children(queue[n].id)) { queue.push(child); removed.add(child.id); }
    }
    for (const { id } of query('SELECT id FROM workspace_databases').all()) {
      if (removed.has(id)) continue;
      const definition = needDatabase(id);
      conflict(!definition.properties.some(p => p.kind === 'relation' && removed.has(p.databaseId)), 'Remove relations to this database before deleting it');
    }
    const updates = new Map();
    const links = [];
    for (const target of queue) {
      if (target.kind !== 'row') continue;
      for (const link of query('SELECT source_row_id AS rowId, property_id AS propertyId FROM workspace_relations WHERE target_row_id = ?').all(target.id)) {
        if (removed.has(link.rowId)) continue;
        links.push({ ...link, targetId: target.id });
        if (!updates.has(link.rowId)) updates.set(link.rowId, needRow(link.rowId));
        const source = updates.get(link.rowId);
        const remaining = (source.cells[link.propertyId] ?? []).filter(id => !removed.has(id));
        if (remaining.length) source.cells[link.propertyId] = remaining;
        else delete source.cells[link.propertyId];
      }
    }
    const deletionId = randomUUID();
    ensureTrash();
    query('INSERT INTO workspace_trash (id, deleted_at, payload) VALUES (?, ?, ?)')
      .run(deletionId, timestamp(), encode(trashPayload(origin, queue, links)));
    query('DELETE FROM workspace_trash WHERE deleted_at < ?')
      .run(new Date(clock().getTime() - TRASH_RETENTION_MS).toISOString());
    for (const row of updates.values()) writeRow(row, row.cells);
    for (const entry of queue.reverse()) {
      query('DELETE FROM workspace_search WHERE page_id = ?').run(entry.id);
      query('DELETE FROM workspace_pages WHERE id = ?').run(entry.id);
    }
    reorder(children(origin.parentId).map(node => node.id));
    return { deleted: queue.length, deletionId, pageIds: [...removed] };
  }
  let trashReady = false;
  function ensureTrash() {
    // Data directories made by beta.1 have no trash table, so make it the first time it is needed.
    if (trashReady) return;
    db.exec(WORKSPACE_TRASH_SCHEMA);
    trashReady = true;
  }
  /** Everything that deleting a page subtree removes, so that restorePage can put it back. */
  function trashPayload(origin, queue, links) {
    const each = sql => queue.flatMap(({ id }) => query(sql).all(id));
    return {
      version: 1, rootId: origin.id, parentId: origin.parentId, position: origin.position,
      pages: queue.map(({ id }) => {
        const row = query('SELECT id, parent_id AS parentId, position, title, kind, inline, generation, revision,'
          + ' created_at AS createdAt, updated_at AS updatedAt, snapshot FROM workspace_pages WHERE id = ?').get(id);
        return { ...row, snapshot: toBase64(row.snapshot) };
      }),
      comments: each('SELECT id, page_id AS pageId, thread_id AS threadId, data FROM workspace_comments WHERE page_id = ?'),
      databases: each('SELECT id, revision, properties, views FROM workspace_databases WHERE id = ?'),
      rows: each('SELECT id, database_id AS databaseId, version, cells FROM workspace_rows WHERE id = ?'),
      attachments: each('SELECT id, page_id AS pageId, name, media_type AS mediaType, digest, size FROM workspace_attachments WHERE page_id = ?'),
      links,
    };
  }
  function restorePage(deletionId) {
    requireValue(isId(deletionId), 'Invalid deletion ID');
    ensureTrash();
    const saved = query('SELECT payload FROM workspace_trash WHERE id = ?').get(deletionId);
    requireValue(saved, 'Nothing to restore', 'NOT_FOUND');
    const trash = decode(saved.payload);
    for (const entry of trash.pages) conflict(!query('SELECT 1 FROM workspace_pages WHERE id = ?').get(entry.id), 'Page already exists');
    const root = trash.pages.find(entry => entry.id === trash.rootId);
    // The old parent may have been deleted since: pages come back at the top, rows cannot (they belong to the database).
    const parentId = trash.parentId !== null && query('SELECT 1 FROM workspace_pages WHERE id = ?').get(trash.parentId) ? trash.parentId : null;
    conflict(root.kind !== 'row' || parentId !== null, 'The database of this row no longer exists');
    const insertPage = query('INSERT INTO workspace_pages (id, parent_id, position, title, kind, inline, generation, revision, created_at, updated_at, snapshot)'
      + ' VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    for (const entry of trash.pages) {
      insertPage.run(entry.id, entry.id === root.id ? parentId : entry.parentId, entry.position, entry.title, entry.kind, entry.inline,
        entry.generation, entry.revision, entry.createdAt, entry.updatedAt, fromBase64(entry.snapshot));
    }
    for (const entry of trash.databases) {
      query('INSERT INTO workspace_databases (id, revision, properties, views) VALUES (?, ?, ?, ?)').run(entry.id, entry.revision, entry.properties, entry.views);
    }
    for (const entry of trash.rows) {
      query('INSERT INTO workspace_rows (id, database_id, version, cells) VALUES (?, ?, ?, ?)').run(entry.id, entry.databaseId, entry.version, '{}');
    }
    for (const entry of [...trash.comments].sort((a, b) => Number(a.threadId !== null) - Number(b.threadId !== null))) {
      query('INSERT INTO workspace_comments VALUES (?, ?, ?, ?)').run(entry.id, entry.pageId, entry.threadId, entry.data);
    }
    for (const entry of trash.attachments) {
      query('INSERT INTO workspace_attachments VALUES (?, ?, ?, ?, ?, ?)').run(entry.id, entry.pageId, entry.name, entry.mediaType, entry.digest, entry.size);
    }
    const exists = id => Boolean(getRow(id));
    for (const entry of trash.rows) {
      // Relations to rows that were deleted after this page was are dropped rather than left dangling.
      const cells = decode(entry.cells);
      for (const property of needDatabase(entry.databaseId).properties) {
        if (property.kind === 'relation' && cells[property.id]) cells[property.id] = cells[property.id].filter(exists);
      }
      writeRow(needRow(entry.id), cells, { bump: false, reindex: false });
    }
    // Rows outside the subtree that pointed into it get those links back, without touching anything else they changed.
    const sources = new Map();
    for (const link of trash.links) {
      if (!exists(link.rowId) || !exists(link.targetId)) continue;
      if (!sources.has(link.rowId)) sources.set(link.rowId, needRow(link.rowId));
      const source = sources.get(link.rowId);
      if (!needDatabase(source.databaseId).properties.some(property => property.id === link.propertyId)) continue;
      const current = source.cells[link.propertyId] ?? [];
      if (!current.includes(link.targetId)) source.cells[link.propertyId] = [...current, link.targetId];
    }
    for (const source of sources.values()) writeRow(source, source.cells);
    for (const entry of trash.pages) withDocument(entry.id, doc => indexPage(entry.id, doc));
    const siblings = children(parentId).filter(node => node.id !== root.id).length;
    place(root.id, parentId, parentId === trash.parentId ? Math.min(trash.position, siblings) : undefined);
    query('DELETE FROM workspace_trash WHERE id = ?').run(deletionId);
    return { restored: trash.pages.length, pageIds: trash.pages.map(entry => entry.id), page: publicPage(page(root.id)) };
  }
  function changeBlock(doc, edit) {
    switch (edit.type) {
      case 'insert': return insertBlock(doc, edit.block, edit.at);
      case 'delete': return deleteBlock(doc, edit.blockId);
      case 'move': return moveBlock(doc, edit.blockId, edit.at);
      case 'duplicate': return duplicateBlock(doc, edit.blockId, edit.at);
      case 'attributes': return setBlockAttributes(doc, edit.blockId, edit.attributes);
      case 'text': return editText(doc, edit.blockId, edit);
      case 'format': return formatText(doc, edit.blockId, edit);
      case 'ensureBlockIds': return ensureBlockIds(doc);
      default: requireValue(false, 'Unknown block edit');
    }
  }
  function getComment(pageId, id) {
    const comment = query('SELECT data FROM workspace_comments WHERE page_id = ? AND id = ?').get(pageId, id);
    requireValue(comment, 'Comment does not exist', 'NOT_FOUND');
    return decode(comment.data);
  }
  function commentsFor(pageId) {
    return query('SELECT data FROM workspace_comments WHERE page_id = ?').all(pageId)
      .map(({ data }) => decode(data)).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  }
  function withDatabaseDraft(id, properties, views) {
    const current = needDatabase(id);
    requireValue(Array.isArray(properties) && Array.isArray(views), 'Invalid database definition');
    const raw = properties.map(normalizeProperty);
    requireValue(unique(raw.map(p => p.id)) && unique(raw.map(p => p.name)), 'Duplicate property ID or name');
    const draft = { ...current, properties: raw };
    const load = target => target === id ? draft : database(target);
    const describe = typeEnvironment(load, formulaLimits);
    draft.properties = raw.map(property => {
      const result = describe(draft, property.id);
      return property.kind === 'formula' ? { ...property, resultType: result.type, dependencies: result.dependencies } : property;
    });
    draft.views = views.map(view => normalizeView(draft, view, describe));
    requireValue(unique(draft.views.map(view => view.id)), 'Duplicate view ID');

    // Other databases can calculate from this database, including via several relations.
    const dependents = [];
    for (const row of query('SELECT id FROM workspace_databases WHERE id <> ?').all(id)) {
      const related = needDatabase(row.id);
      const properties = related.properties.map(property => {
        const result = describe(related, property.id);
        return property.kind === 'formula' ? { ...property, resultType: result.type, dependencies: result.dependencies } : property;
      });
      const views = related.views.map(view => normalizeView(related, view, describe));
      if (encode(properties) !== encode(related.properties) || encode(views) !== encode(related.views)) {
        dependents.push({ ...related, properties, views });
      }
    }
    return { draft, dependents };
  }
  function saveDefinition(id, properties, views, ifRevision) {
    const current = needDatabase(id);
    conflict(current.revision === ifRevision, 'Database definition changed');
    const { draft, dependents } = withDatabaseDraft(id, properties, views);
    const inputs = new Set(draft.properties.map(p => p.id));
    const changes = rows(id).map(row => {
      const cells = Object.fromEntries(Object.entries(row.cells).filter(([propertyId]) => inputs.has(propertyId)));
      return [row, validateCells(draft, cells, getRow)];
    });
    const save = query('UPDATE workspace_databases SET properties = ?, views = ?, revision = revision + 1 WHERE id = ?');
    for (const next of [draft, ...dependents]) save.run(encode(next.properties), encode(next.views), next.id);
    for (const [row, cells] of changes) writeRow(row, cells, { bump: encode(cells) !== encode(row.cells) });
    return needDatabase(id);
  }
  function viewData(id, viewId, { offset = 0, limit = Infinity, allRows = false } = {}, includedRows, includedDatabases) {
    requireValue(isIndex(offset) && (limit === Infinity || (isIndex(limit) && limit > 0)), 'Invalid view pagination');
    const definition = needDatabase(id);
    const view = definition.views.find(v => v.id === viewId);
    requireValue(view, 'View does not exist', 'NOT_FOUND');
    const read = rowCalculator({ getRow, getDatabase: database, now: timestamp(), limits: formulaLimits,
      canReadRow: row => !includedRows || includedRows.has(row.id),
      canReadDatabase: target => !includedDatabases || includedDatabases.has(target) });
    const candidates = includedRows ? rows(id).filter(row => includedRows.has(row.id)) : rows(id);
    const projection = allRows ? { ...view, settings: { ...view.settings, filters: [], sorts: [] } } : view;
    const projected = projectView(definition, candidates, projection, read, { offset, limit });
    return { database: definition, view, ...projected,
      relatedTitles: relationTitles(definition, projected.rows, projected.groups, view.settings.groupBy) };
  }
  function createRow({ databaseId, id, title, beforeRowId, position, cells = {} }) {
    const definition = needDatabase(databaseId);
    checkCapacity({ operation: 'createRow', databaseId });
    const at = beforeRowId === undefined ? position : rowPosition(databaseId, beforeRowId);
    const entry = createPage({ id, title, position: at, parentId: databaseId }, 'row');
    query('INSERT INTO workspace_rows (id, database_id, cells) VALUES (?, ?, ?)').run(entry.id, databaseId, '{}');
    const row = needRow(entry.id);
    writeRow(row, validateCells(definition, cells, getRow), { bump: false });
    return needRow(entry.id);
  }
  function readAttachment(id) {
    const media = query('SELECT ' + attachmentFields + ' FROM workspace_attachments WHERE id = ?').get(id);
    requireValue(media, 'Attachment does not exist', 'NOT_FOUND');
    const bytes = fs.readFileSync(path.join(dataDir, 'workspace-attachments', media.digest));
    requireValue(bytes.length === media.size && digestOf(bytes) === media.digest, 'Attachment content is damaged');
    return { ...media, bytes: toBase64(bytes) };
  }
  function putAttachment({ id = randomUUID(), pageId, name, mediaType = 'application/octet-stream', bytes }) {
    page(pageId);
    requireValue(isId(id) && isText(name) && name.trim() && isText(mediaType) &&
      /^[\w.+-]+\/[\w.+-]+$/.test(mediaType), 'Invalid attachment metadata');
    const content = fromBase64(bytes);
    const digest = digestOf(content);
    checkCapacity({ operation: 'addAttachment', pageId, bytes: content.length });
    const dir = path.join(dataDir, 'workspace-attachments');
    fs.mkdirSync(dir, { recursive: true });
    const destination = path.join(dir, digest);
    if (!fs.existsSync(destination)) {
      const pending = path.join(dir, '.' + randomUUID() + '.tmp');
      try {
        fs.writeFileSync(pending, content, { flag: 'wx', flush: true });
        fs.renameSync(pending, destination);
      } finally { fs.rmSync(pending, { force: true }); }
    }
    query('INSERT INTO workspace_attachments VALUES (?, ?, ?, ?, ?, ?)').run(id, pageId, name, mediaType, digest, content.length);
    return { id, pageId, name, mediaType, size: content.length, digest };
  }

  const service = {
    listPages({ parentId = null, showInternal = false, all = false } = {}) {
      if (all) {
        const filter = showInternal ? '' : " WHERE inline = 0 AND kind <> 'row'";
        return query('SELECT ' + pageFields + ' FROM workspace_pages' + filter + ' ORDER BY position, id').all().map(publicPage);
      }
      if (parentId !== null) page(parentId);
      return children(parentId, { showInternal });
    },
    createPage({ requestId, ...input }) { return once(requestId, 'createPage', input, () => createPage(input)); },
    getPage({ id, includeEmptyText = false }) {
      return withDocument(id, (doc, entry) => ({
        ...publicPage(entry), blocks: blocksOf(doc, { includeEmptyText }),
        snapshot: toBase64(snapshotOf(doc)), vector: toBase64(stateVectorOf(doc)),
        attachments: query('SELECT ' + attachmentFields + ' FROM workspace_attachments WHERE page_id = ? ORDER BY id').all(id),
      }));
    },
    updatePage({ id, title, parentId, position, ifRevision }) {
      return transaction(db, () => {
        const entry = page(id);
        if (ifRevision !== undefined) conflict(entry.revision === ifRevision, 'Page changed');
        if (title !== undefined) renamePage(entry, title);
        if (parentId !== undefined || position !== undefined) movePage(entry, parentId === undefined ? entry.parentId : parentId, position);
        return publicPage(page(id));
      });
    },
    deletePage({ id, ifRevision }) {
      return transaction(db, () => {
        conflict(page(id).revision === ifRevision, 'Page changed');
        return deletePage(id);
      });
    },
    restorePage({ deletionId }) { return transaction(db, () => restorePage(deletionId)); },
    editBlocks({ id, ifRevision, edits }) {
      requireValue(Array.isArray(edits), 'Block edits must be a list');
      return transaction(db, () => withDocument(id, (doc, entry) => {
        conflict(ifRevision === entry.revision, 'Page changed');
        const results = [];
        doc.transact(() => {
          for (const edit of edits) {
            requireValue(isObject(edit), 'Invalid block edit');
            const affected = edit.type === 'move' ? commentsFor(id).flatMap(comment => {
              const range = resolveRange(doc, comment.range);
              return range && [range.start.blockId, range.end.blockId].includes(edit.blockId) ? [[comment, range]] : [];
            }) : [];
            results.push(changeBlock(doc, edit) ?? null);
            for (const [comment, range] of affected) {
              // A move rebuilds the XML element, so reattach ranges in the same SQLite transaction.
              try { comment.range = makeRange(doc, range); }
              catch (error) { if (error.code !== 'INVALID') throw error; }
              query('UPDATE workspace_comments SET data = ? WHERE id = ?').run(encode(comment), comment.id);
            }
          }
        });
        return { page: persistDocument(doc, entry), results };
      }));
    },
    exchange({ id, generation, vector, update }) {
      return transaction(db, () => withDocument(id, (doc, entry) => {
        requireValue(entry.generation === generation, 'Page generation changed', 'GENERATION');
        if (update !== undefined) applyPageUpdate(doc, fromBase64(update));
        return { page: persistDocument(doc, entry), vector: toBase64(stateVectorOf(doc)),
          update: toBase64(vector === undefined ? snapshotOf(doc) : diffOf(doc, fromBase64(vector))) };
      }));
    },
    addComment({ pageId, threadId = null, blockId = null, range, author, body, requestId }) {
      const input = { pageId, threadId, blockId, range, author, body };
      return once(requestId, 'addComment', input, () => withDocument(pageId, doc => {
        requireValue(isText(author) && author.trim() && isText(body) && body.trim(), 'Invalid comment');
        if (threadId) {
          requireValue(getComment(pageId, threadId).threadId === null && !range && blockId === null, 'Reply must target a thread');
        }
        if (blockId) requireValue(blocksOf(doc).some(block => block.attrs.blockId === blockId), 'Comment block does not exist');
        const relative = range ? makeRange(doc, range) : null;
        requireValue(!blockId || !relative || blockId === relative.start.blockId, 'Comment anchor does not match block');
        const comment = { id: randomUUID(), pageId, threadId, blockId: blockId ?? relative?.start.blockId ?? null,
          range: relative, author, body, createdAt: timestamp(), resolvedAt: null };
        query('INSERT INTO workspace_comments VALUES (?, ?, ?, ?)').run(comment.id, pageId, threadId, encode(comment));
        return comment;
      }));
    },
    listComments({ pageId }) {
      return withDocument(pageId, doc => commentsFor(pageId).map(comment => ({
        ...comment, selection: resolveRange(doc, comment.range),
      })));
    },
    resolveComment({ pageId, id, resolved }) {
      requireValue(typeof resolved === 'boolean', 'Expected resolved state');
      return transaction(db, () => {
        const comment = getComment(pageId, id);
        requireValue(comment.threadId === null, 'Resolve the thread, not a reply');
        comment.resolvedAt = resolved ? comment.resolvedAt ?? timestamp() : null;
        query('UPDATE workspace_comments SET data = ? WHERE id = ?').run(encode(comment), id);
        return comment;
      });
    },
    search({ text, offset = 0, limit = -1 }) {
      requireValue(isText(text) && isIndex(offset) && (limit === -1 || isIndex(limit)), 'Invalid search request');
      const term = text.trim();
      if (!term) return [];
      const longer = [...term].length >= 3;
      return query('SELECT page_id AS pageId, block_id AS blockId, source, s.text, p.title FROM workspace_search s'
        + ' JOIN workspace_pages p ON p.id = s.page_id WHERE '
        + (longer ? 'workspace_search MATCH ?' : 'instr(lower(s.text), lower(?)) > 0')
        + ' ORDER BY ' + (longer ? 'rank, ' : '') + 'p.id, s.rowid LIMIT ? OFFSET ?')
        .all(longer ? '"' + term.replaceAll('"', '""') + '"' : term, limit, offset);
    },
    createDatabase({ requestId, ...input }) {
      return once(requestId, 'createDatabase', input, () => {
        const { id, title, parentId = null, position, inline = false, blockAt, blockId, properties = [], views } = input;
        requireValue(typeof inline === 'boolean' && (!inline || parentId !== null), 'Inline database requires a page');
        const origin = createPage({ id, title, parentId, position }, 'database', inline);
        query('INSERT INTO workspace_databases (id, properties, views) VALUES (?, ?, ?)').run(origin.id, '[]', '[]');
        const result = saveDefinition(origin.id, properties,
          views ?? [{ id: randomUUID(), name: 'Table', kind: 'table' }], 1);
        if (!inline) return { database: result, page: origin };
        requireValue(result.views.length, 'Inline database requires a view');
        return withDocument(parentId, (doc, entry) => {
          const placement = insertBlock(doc, { type: 'databaseView', attrs: { blockId, databaseId: origin.id,
            viewId: result.views[0].id, display: 'inline' } }, blockAt);
          persistDocument(doc, entry);
          return { database: result, page: origin, blockId: placement };
        });
      });
    },
    getDatabase({ id }) { return needDatabase(id); },
    listDatabases() {
      return query('SELECT p.id, p.title FROM workspace_databases d JOIN workspace_pages p USING(id) ORDER BY p.title, p.id').all();
    },
    saveDatabase({ id, properties, views, ifRevision }) {
      return transaction(db, () => saveDefinition(id, properties, views, ifRevision));
    },
    parseFormula({ databaseId, source }) {
      const definition = needDatabase(databaseId);
      return parseFormula(source, name => {
        const byId = field(definition, name);
        if (byId) return byId.id;
        const matches = definition.properties.filter(property => property.name === name);
        return matches.length === 1 ? matches[0].id : undefined;
      }, formulaLimits);
    },
    getView({ databaseId, viewId, ...options }) { return viewData(databaseId, viewId, options); },
    resolveView({ pageId, blockId, viewId, ...options }) {
      return withDocument(pageId, doc => {
        const block = blocksOf(doc).find(block => block.attrs.blockId === blockId && block.type === 'databaseView');
        if (!block) return null;
        const definition = database(block.attrs.databaseId);
        if (!definition?.views.some(view => view.id === block.attrs.viewId)) return null;
        return viewData(definition.id, viewId ?? block.attrs.viewId, options);
      });
    },
    createRow({ requestId, ...input }) { return once(requestId, 'createRow', input, () => createRow(input)); },
    getRow({ id, includeValues = false }) {
      const row = needRow(id);
      if (!includeValues) return row;
      const definition = needDatabase(row.databaseId);
      const read = rowCalculator({ getRow, getDatabase: database, now: timestamp(), limits: formulaLimits });
      const values = Object.fromEntries(definition.properties.map(property => [property.id, read(definition, row, property.id)]));
      return { ...row, values, relatedTitles: relationTitles(definition, [{ values }]) };
    },
    updateRow({ requestId, ...input }) {
      return once(requestId, 'updateRow', input, () => {
        const { id, title, cells = {}, beforeRowId, position, ifVersion } = input;
        const row = needRow(id);
        conflict(row.version === ifVersion, 'Row changed');
        requireValue(isObject(cells), 'Invalid row patch');
        const next = validateCells(needDatabase(row.databaseId), { ...row.cells, ...cells }, getRow);
        if (title !== undefined) {
          requireValue(isText(title), 'Invalid row title');
          query('UPDATE workspace_pages SET title = ?, revision = revision + 1 WHERE id = ?').run(title, id);
        }
        const at = beforeRowId === undefined ? position : rowPosition(row.databaseId, beforeRowId, id);
        if (at !== undefined) place(id, row.databaseId, at);
        writeRow(row, next);
        return needRow(id);
      });
    },
    backlinks({ rowId }) {
      needRow(rowId);
      return query('SELECT source_row_id AS rowId, property_id AS propertyId FROM workspace_relations WHERE target_row_id = ? ORDER BY rowId, propertyId').all(rowId);
    },
    addAttachment({ requestId, ...input }) { return once(requestId, 'addAttachment', input, () => putAttachment(input)); },
    getAttachment({ id }) { return readAttachment(id); },
  };
  return { ...service, transfer: {
    children, rows, page, database, createPage, createRow, withDocument, persistDocument,
    projectExportView: (id, viewId, includedRows, includedDatabases) => viewData(id, viewId, {}, includedRows, includedDatabases),
    createEmptyDatabase(id) {
      query('INSERT INTO workspace_databases (id, properties, views) VALUES (?, ?, ?)').run(id, '[]', '[]');
    },
    stageDefinition(id, properties, views) {
      query('UPDATE workspace_databases SET properties = ?, views = ? WHERE id = ?').run(encode(properties), encode(views), id);
    },
    validateDefinition(id) {
      const definition = needDatabase(id);
      const { draft } = withDatabaseDraft(id, definition.properties, definition.views);
      query('UPDATE workspace_databases SET properties = ?, views = ? WHERE id = ?').run(encode(draft.properties), encode(draft.views), id);
    },
    importCells(id, cells) {
      const row = needRow(id);
      writeRow(row, validateCells(needDatabase(row.databaseId), cells, getRow), { bump: false });
    },
    restoreTimestamps(id, createdAt, updatedAt) {
      query('UPDATE workspace_pages SET created_at = ?, updated_at = ? WHERE id = ?').run(createdAt, updatedAt, id);
    },
    putAttachment, once,
    commentsFor,
    importComment(comment) {
      query('INSERT INTO workspace_comments VALUES (?, ?, ?, ?)').run(comment.id, comment.pageId, comment.threadId, encode(comment));
    },
  } };
}
