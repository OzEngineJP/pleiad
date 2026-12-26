import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { restoreColumnSettings } from './column-settings.mjs';
import { transaction } from '../sqlite-transaction.mjs';
import {
  addChildPageBlock, applyBlockEdit, applyPageUpdate, blockText, blocksOf, createPageDocument, diffOf, insertBlock, removeChildPageBlocks, staleChildCleanup,
  makeRange, resolveRange, snapshotOf, stateVectorOf, validateDocument, withPath,
} from './document.mjs';
import { convertCell, field, mergeViewSettings, normalizeProperty, normalizeView, projectView, rowCalculator, typeEnvironment, validateCells } from '../workspace-data-core/database.mjs';
import { FORMULA_LIMITS, parseFormula } from '../workspace-data-core/formula.mjs';
import { decode, encode, fromBase64, isId, isIndex, isObject, isText, requireValue, toBase64, unique } from '../workspace-data-core/validation.mjs';
import { WORKSPACE_MOVES_SCHEMA, WORKSPACE_PEOPLE_SCHEMA, WORKSPACE_PROPERTY_TRASH_SCHEMA, WORKSPACE_TRASH_SCHEMA } from './schema.mjs';

const digestOf = bytes => createHash('sha256').update(bytes).digest('hex');
const pageFields = 'id, parent_id AS parentId, position, title, kind, inline, generation, revision, created_at AS createdAt, updated_at AS updatedAt';
const rowFields = 'r.database_id AS databaseId, r.version, r.cells';
const attachmentFields = 'id, page_id AS pageId, name, media_type AS mediaType, digest, size';
const publicPage = ({ snapshot, inline, ...page }) => ({ ...page, inline: Boolean(inline) });
const conflict = (condition, message) => requireValue(condition, message, 'CONFLICT');
// How long a deleted page subtree can still be restored. There is no trash screen: this is the undo behind the "元に戻す" toast.
const TRASH_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

// What the screen may offer on pages kept in this store, and the HTTP status of each refusal. Shared with the two places that
// serve the store: this PC (http.mjs) and a self-hosted server (relay/pages.mjs).
export const STORE_CAPABILITIES = Object.freeze({ groupBy: true, subItems: true, viewDelete: true });
export const ERROR_STATUS = new Map([['NOT_FOUND', 404], ['CONFLICT', 409], ['GENERATION', 409],
  ['FORBIDDEN', 403], ['CAPACITY', 413], ['STOPPED', 409], ['MOVE_INCOMPLETE', 409], ['MOVE_ABANDONED', 409]]);

// db has the workspace tables (schema.mjs) and attachmentsDir holds the attached files; opening them is the caller's job
// (index.mjs on this PC).
// actor() names the person making the current write (the created_by and updated_by columns); null leaves them as they were.
// linkChildPages: moving, deleting and restoring a page also updates the child-page blocks in the bodies of its old and new
// parents, so the tree and the bodies agree. Pleiad Plus's own server does not; its operations (core/plus/workspace-operations.mjs)
// do it for Plus, so the test double that stands in for Plus turns this off.
export function workspaceData(db, { attachmentsDir, clock = () => new Date(), checkCapacity = () => {},
  formulaLimits: formulaLimitOverrides, actor = () => null, linkChildPages = true } = {}) {
  const formulaLimits = { ...FORMULA_LIMITS, ...formulaLimitOverrides };
  const timestamp = () => clock().toISOString();
  const statements = new Map();
  function query(sql) {
    if (!statements.has(sql)) statements.set(sql, db.prepare(sql));
    return statements.get(sql);
  }
  let peopleReady = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'workspace_page_people'").get());
  function ensurePeople() {
    if (peopleReady) return;
    db.exec(WORKSPACE_PEOPLE_SCHEMA);
    peopleReady = true;
  }
  function peopleOf(id) {
    const row = peopleReady && query('SELECT created_by AS createdBy, updated_by AS updatedBy FROM workspace_page_people WHERE page_id = ?').get(id);
    return { createdBy: row?.createdBy ?? null, updatedBy: row?.updatedBy ?? null };
  }
  function touchPerson(id, created = false) {
    const person = actor();
    if (!isText(person) || !person.trim()) return;
    ensurePeople();
    query('INSERT INTO workspace_page_people (page_id, created_by, updated_by) VALUES (?, ?, ?)'
      + ' ON CONFLICT(page_id) DO UPDATE SET updated_by = excluded.updated_by').run(id, created ? person : null, person);
  }
  const attachmentOwner = id => query('SELECT page_id AS pageId FROM workspace_attachments WHERE id = ?').get(id);
  // Cells of a removed column stay under its id while the column is in this database's property trash. They are not
  // part of the definition, so validate them out and carry them through untouched; the purge removes them after 7 days.
  // Any other id that the definition does not know is not carried: it is validated (and refused) like any unknown cell.
  const checkCells = (definition, cells, rowId) => {
    const trashed = trashedProperties(definition.id);
    const hidden = Object.fromEntries(Object.entries(cells).filter(([id]) => id !== 'title' && !field(definition, id) && trashed.has(id)));
    const visible = Object.fromEntries(Object.entries(cells).filter(([id]) => !Object.hasOwn(hidden, id)));
    return { ...validateCells(definition, visible, getRow, { rowId, getAttachment: attachmentOwner }), ...hidden };
  };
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
    return { ...publicPage(row), cells: decode(row.cells), ...peopleOf(row.id) };
  }
  function fileDetails(definition, visibleRows) {
    const files = {};
    for (const property of definition.properties) {
      if (property.kind !== 'file') continue;
      for (const row of visibleRows) {
        for (const id of row.values[property.id]?.value ?? []) {
          const media = files[id] ? null : query('SELECT id, name, media_type AS mediaType, size FROM workspace_attachments WHERE id = ?').get(id);
          if (media) files[id] = { ...media };
        }
      }
    }
    return files;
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
    touchPerson(entry.id);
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
      touchPerson(id, true);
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
    touchPerson(entry.id);
    if (entry.kind === 'row') query('UPDATE workspace_rows SET version = version + 1 WHERE id = ?').run(entry.id);
    withDocument(entry.id, doc => indexPage(entry.id, doc));
  }
  /** Changes the body of the page `parentId` (when it exists) in the same transaction; what `change` returns is passed back. */
  function editBody(parentId, change) {
    if (!linkChildPages || parentId === null || !query('SELECT 1 FROM workspace_pages WHERE id = ?').get(parentId)) return undefined;
    return withDocument(parentId, (doc, entry) => {
      const result = change(doc);
      persistDocument(doc, entry);
      return result;
    });
  }
  // A child page is a block in its parent's body as well as a row in the tree. Rows and databases are not shown as blocks.
  const shownAsBlock = entry => entry.kind === 'page' && !entry.inline;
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
    if (entry.parentId !== parentId) {
      reorder(children(entry.parentId).map(node => node.id));
      // The old parent loses the block, the new one gets it at the end (the page itself stays as it is)
      editBody(entry.parentId, doc => removeChildPageBlocks(doc, entry.id));
      if (shownAsBlock(entry)) editBody(parentId, doc => addChildPageBlock(doc, entry.id));
    }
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
    if (bump) {
      query('UPDATE workspace_pages SET updated_at = ? WHERE id = ?').run(timestamp(), row.id);
      touchPerson(row.id);
    }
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
      conflict(!definition.properties.some(p => p.kind === 'relation' && !p.unavailable && removed.has(p.databaseId)), 'Remove relations to this database before deleting it');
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
    // The parent's body drops the block with the page; where it was is kept, so that restoring puts it back there
    const parentBlock = origin.kind === 'row' ? undefined : editBody(origin.parentId, doc => removeChildPageBlocks(doc, origin.id));
    query('INSERT INTO workspace_trash (id, deleted_at, payload) VALUES (?, ?, ?)')
      .run(deletionId, timestamp(), encode({ ...trashPayload(origin, queue, links), ...(parentBlock && { parentBlock }) }));
    for (const row of updates.values()) writeRow(row, row.cells);
    for (const entry of queue.reverse()) {
      query('DELETE FROM workspace_search WHERE page_id = ?').run(entry.id);
      query('DELETE FROM workspace_pages WHERE id = ?').run(entry.id);
    }
    // After the rows above are written, so that their stale copies cannot bring a purged column's values back
    purgeExpiredTrash();
    reorder(children(origin.parentId).map(node => node.id));
    return { deleted: queue.length, deletionId, pageIds: [...removed] };
  }
  let trashReady = false;
  let propertyTrashReady = false;
  let movesReady = false;
  function ensureTrash() {
    // Data directories made by beta.1 have no trash table, so make it the first time it is needed.
    if (trashReady) return;
    db.exec(WORKSPACE_TRASH_SCHEMA);
    trashReady = true;
  }
  function ensurePropertyTrash() {
    if (propertyTrashReady) return;
    db.exec(WORKSPACE_PROPERTY_TRASH_SCHEMA);
    propertyTrashReady = true;
  }
  function trashedProperties(databaseId) {
    ensurePropertyTrash();
    return new Set(query('SELECT property_id AS propertyId FROM workspace_property_trash WHERE database_id = ?').all(databaseId).map(item => item.propertyId));
  }
  // Pages and columns whose undo time (7 days) has passed are removed for good. Columns lose the values their rows kept
  // under their ids. This runs wherever the page trash is swept: when a page is deleted and when a definition is saved.
  function purgeExpiredTrash() {
    const cutoff = new Date(clock().getTime() - TRASH_RETENTION_MS).toISOString();
    ensureTrash();
    query('DELETE FROM workspace_trash WHERE deleted_at < ?').run(cutoff);
    ensurePropertyTrash();
    const expired = query('SELECT database_id AS databaseId, property_id AS propertyId FROM workspace_property_trash WHERE deleted_at < ?').all(cutoff);
    for (const { databaseId, propertyId } of expired) {
      for (const row of rows(databaseId)) {
        if (!(propertyId in row.cells)) continue;
        const { [propertyId]: _dropped, ...cells } = row.cells;
        writeRow(row, cells, { bump: false, reindex: false });
      }
    }
    query('DELETE FROM workspace_property_trash WHERE deleted_at < ?').run(cutoff);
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
      ...(peopleReady && { people: each('SELECT page_id AS pageId, created_by AS createdBy, updated_by AS updatedBy FROM workspace_page_people WHERE page_id = ?') }),
    };
  }
  function trashEntries() {
    ensureTrash();
    return query('SELECT id, deleted_at AS deletedAt, payload FROM workspace_trash ORDER BY deleted_at DESC, id').all().flatMap(row => {
      let trash;
      try { trash = decode(row.payload); } catch { return []; }
      const root = Array.isArray(trash.pages) ? trash.pages.find(entry => entry.id === trash.rootId) : undefined;
      if (!root) return [];
      return [{
        deletionId: row.id, pageId: root.id, title: root.title, kind: root.kind,
        parentId: trash.parentId ?? null, position: trash.position ?? 0,
        pageIds: trash.pages.map(entry => entry.id), deletedAt: row.deletedAt,
      }];
    });
  }
  function purgeTrash(deletionId) {
    requireValue(isId(deletionId), 'Invalid deletion ID');
    ensureTrash();
    const result = query('DELETE FROM workspace_trash WHERE id = ?').run(deletionId);
    requireValue(result.changes > 0, 'Nothing to delete', 'NOT_FOUND');
    return { purged: true, deletionId };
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
    for (const entry of trash.people ?? []) {
      ensurePeople();
      query('INSERT INTO workspace_page_people (page_id, created_by, updated_by) VALUES (?, ?, ?)').run(entry.pageId, entry.createdBy, entry.updatedBy);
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
    // The block comes back where it was (a deletion from before the blocks were kept in step has none: its block never left)
    if (trash.parentBlock && shownAsBlock(root)) {
      editBody(parentId, doc => addChildPageBlock(doc, root.id,
        parentId === trash.parentId ? { at: trash.parentBlock.index, blockId: trash.parentBlock.blockId } : {}));
    }
    query('DELETE FROM workspace_trash WHERE id = ?').run(deletionId);
    return { restored: trash.pages.length, pageIds: trash.pages.map(entry => entry.id), page: publicPage(page(root.id)) };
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
  /**
   * A two-way relation's other side comes and goes with it, as Notion's "Show on <database>": naming a pairedPropertyId
   * that the target does not have yet makes it there (several links each, named pairedName or after this database), and
   * dropping the pair, or the relation, removes the other side together with its cells and its places in views.
   */
  function pairDrafts(id, input, current, draft) {
    const drafts = new Map([[id, draft]]);
    const draftOf = target => {
      if (!drafts.has(target)) {
        const stored = database(target);
        if (!stored) return undefined;
        drafts.set(target, { ...stored, properties: [...stored.properties], views: [...stored.views] });
      }
      return drafts.get(target);
    };
    const pairing = { added: [], removed: [] };
    for (const old of current.properties) {
      if (old.kind !== 'relation' || !old.pairedPropertyId || old.unavailable) continue;
      const now = draft.properties.find(p => p.id === old.id);
      if (now?.kind === 'relation' && now.pairedPropertyId === old.pairedPropertyId && now.databaseId === old.databaseId) continue;
      const other = draftOf(old.databaseId);
      if (!other?.properties.some(p => p.id === old.pairedPropertyId)) continue;
      other.properties = other.properties.filter(p => p.id !== old.pairedPropertyId);
      other.views = other.views.map(view => withoutColumn(view, old.pairedPropertyId));
      pairing.removed.push({ databaseId: old.databaseId, propertyId: old.pairedPropertyId });
    }
    for (const property of [...draft.properties]) {
      if (property.kind !== 'relation' || !property.pairedPropertyId || property.unavailable) continue;
      const other = draftOf(property.databaseId);
      requireValue(other, 'Unknown relation target');
      if (other.properties.some(p => p.id === property.pairedPropertyId)) continue;
      ensurePropertyTrash();
      const trash = query('SELECT property FROM workspace_property_trash WHERE database_id = ? AND property_id = ?').get(id, property.id);
      const pair = trash && decode(trash.property).removedPair;
      const restoring = pair && pair.property.id === property.pairedPropertyId && pair.databaseId === property.databaseId;
      const { pairedName } = input.find(p => p.id === property.id);
      requireValue(pairedName === undefined || (isText(pairedName) && pairedName.trim()), 'Invalid paired relation name');
      const base = restoring ? pair.property.name : pairedName?.trim() || page(id).title.trim() || 'Related';
      let name = base;
      for (let n = 2; other.properties.some(p => p.name === name); n++) name = base + ' ' + n;
      if (restoring) {
        other.properties.splice(pair.index, 0, { ...pair.property, name });
        other.views = other.views.map(view => {
          const before = pair.views.find(item => item.id === view.id);
          return before ? { ...view, settings: restoreColumnSettings(view.settings, before.settings, pair.property.id) } : view;
        });
      } else {
        other.properties.push({ id: property.pairedPropertyId, name, kind: 'relation', databaseId: id, multiple: true, pairedPropertyId: property.id });
      }
      pairing.added.push({ databaseId: id, propertyId: property.id, targetDatabaseId: property.databaseId, targetPropertyId: property.pairedPropertyId });
    }
    return { drafts, pairing };
  }
  function withoutColumn(view, propertyId) {
    const { columns, columnWidths, filters = [], sorts = [], groupBy, subItems } = view.settings ?? {};
    const settings = { ...view.settings, filters: filters.filter(f => f.propertyId !== propertyId), sorts: sorts.filter(s => s.propertyId !== propertyId) };
    if (columns) settings.columns = columns.filter(c => c !== propertyId);
    if (columnWidths) settings.columnWidths = Object.fromEntries(Object.entries(columnWidths).filter(([c]) => c !== propertyId));
    if (groupBy === propertyId) delete settings.groupBy;
    if (subItems === propertyId) delete settings.subItems;
    return { ...view, settings };
  }
  // A deleted select option also leaves the saved filters that name it, as Plus's changeOptions does.
  function withoutRemovedOptions(current, draft) {
    const gone = new Map();
    for (const before of current.properties) {
      const after = draft.properties.find(p => p.id === before.id);
      if (!after || !['select', 'multi_select'].includes(before.kind) || after.kind !== before.kind) continue;
      const ids = before.options.filter(o => !after.options.some(a => a.id === o.id)).map(o => o.id);
      if (ids.length) gone.set(before.id, new Set(ids));
    }
    if (!gone.size) return draft.views;
    return draft.views.map(view => {
      const filters = view?.settings?.filters;
      if (!Array.isArray(filters)) return view;
      const kept = filters.filter(f => !gone.get(f?.propertyId)?.has(f?.value));
      return kept.length === filters.length ? view : { ...view, settings: { ...view.settings, filters: kept } };
    });
  }
  function withDatabaseDraft(id, properties, views) {
    const current = needDatabase(id);
    requireValue(Array.isArray(properties) && Array.isArray(views), 'Invalid database definition');
    const raw = properties.map(normalizeProperty);
    requireValue(unique(raw.map(p => p.id)) && unique(raw.map(p => p.name)), 'Duplicate property ID or name');
    // A database keeps at least one view (the tab menu deletes the others)
    requireValue(views.length > 0 || current.views.length === 0, 'Invalid database definition');
    // A view the client already knows keeps a key it did not send; null removes one it explicitly cleared.
    // Unknown keys ride along too, so saving with an older screen does not erase a newer host's settings.
    const mergedViews = views.map(view => {
      const before = current.views.find(item => item.id === view?.id);
      return before ? { ...view, settings: mergeViewSettings(before.settings, view.settings ?? {}) } : view;
    });
    const draft = { ...current, properties: raw, views: mergedViews };
    const { drafts, pairing } = pairDrafts(id, properties, current, draft);
    requireValue(unique(draft.properties.map(p => p.id)) && unique(draft.properties.map(p => p.name)), 'Duplicate property ID or name');
    const load = target => drafts.get(target) ?? database(target);
    const describe = typeEnvironment(load, formulaLimits);
    draft.properties = draft.properties.map(property => {
      const result = describe(draft, property.id);
      return property.kind === 'formula' ? { ...property, resultType: result.type, dependencies: result.dependencies } : property;
    });
    draft.views = withoutRemovedOptions(current, draft).map(view => normalizeView(draft, view, describe));
    requireValue(unique(draft.views.map(view => view.id)), 'Duplicate view ID');

    // Other databases can calculate from this database, including via several relations.
    const dependents = [];
    for (const row of query('SELECT id FROM workspace_databases WHERE id <> ?').all(id)) {
      const related = load(row.id);
      const stored = needDatabase(row.id);
      const properties = related.properties.map(property => {
        const result = describe(related, property.id);
        return property.kind === 'formula' ? { ...property, resultType: result.type, dependencies: result.dependencies } : property;
      });
      const views = related.views.map(view => normalizeView(related, view, describe));
      if (encode(properties) !== encode(stored.properties) || encode(views) !== encode(stored.views)) {
        dependents.push({ ...related, properties, views });
      }
    }
    return { draft, dependents, pairing };
  }
  /** Whether another page links to this view (an inline database's own placement is not a link). */
  function viewLinked(databaseId, viewId) {
    for (const entry of query('SELECT snapshot FROM workspace_pages').all()) {
      const doc = createPageDocument(entry.snapshot);
      try {
        if (blocksOf(doc).some(block => block.type === 'databaseView' && block.attrs.display === 'linked'
          && block.attrs.databaseId === databaseId && block.attrs.viewId === viewId)) return true;
      } finally { doc.destroy(); }
    }
    return false;
  }
  function saveDefinition(id, properties, views, ifRevision) {
    const current = needDatabase(id);
    conflict(current.revision === ifRevision, 'Database definition changed');
    purgeExpiredTrash();
    const { draft, dependents, pairing } = withDatabaseDraft(id, properties, views);
    const removedProperties = current.properties.filter(property => !draft.properties.some(item => item.id === property.id));
    if (removedProperties.length) {
      const insert = query('INSERT OR REPLACE INTO workspace_property_trash (database_id, property_id, deleted_at, property) VALUES (?, ?, ?, ?)');
      for (const property of removedProperties) {
        const removed = pairing.removed.find(item => item.databaseId === property.databaseId && item.propertyId === property.pairedPropertyId);
        const other = removed && needDatabase(removed.databaseId);
        const index = other?.properties.findIndex(p => p.id === removed.propertyId);
        const saved = other ? { ...property, removedPair: { databaseId: other.id, index, property: other.properties[index], views: other.views } } : property;
        insert.run(id, property.id, timestamp(), encode(saved));
      }
    }
    for (const property of draft.properties) query('DELETE FROM workspace_property_trash WHERE database_id = ? AND property_id = ?').run(id, property.id);
    const kept = new Set(draft.views.map(view => view.id));
    for (const removed of current.views.filter(view => !kept.has(view.id))) {
      requireValue(!viewLinked(id, removed.id), 'view_in_use', 'CONFLICT');
    }
    const inputs = new Map(draft.properties.map(p => [p.id, p]));
    const before = new Map(current.properties.map(p => [p.id, p]));
    // A column that changes kind (or a relation its target) converts or drops its cells first, as Plus does
    const changes = rows(id).map(row => {
      const cells = Object.fromEntries(Object.entries(row.cells).flatMap(([propertyId, value]) => {
        const to = inputs.get(propertyId);
        const from = before.get(propertyId);
        if (!to) return [[propertyId, value]];
        const next = from ? convertCell(from, to, value) : value;
        return next === null ? [] : [[propertyId, next]];
      }));
      return [row, checkCells(draft, cells, row.id)];
    });
    const save = query('UPDATE workspace_databases SET properties = ?, views = ?, revision = revision + 1 WHERE id = ?');
    for (const next of [draft, ...dependents]) save.run(encode(next.properties), encode(next.views), next.id);
    for (const [row, cells] of changes) writeRow(row, cells, { bump: encode(cells) !== encode(row.cells) });
    // The other side of a removed pair loses its cells; a new pair's other side starts with the links already made here.
    for (const { databaseId, propertyId } of pairing.removed) {
      for (const row of rows(databaseId)) {
        if (!(propertyId in row.cells)) continue;
        const { [propertyId]: _dropped, ...cells } = row.cells;
        writeRow(row, cells);
      }
    }
    for (const { databaseId, propertyId, targetPropertyId } of pairing.added) {
      const pending = new Map();
      for (const source of rows(databaseId)) {
        for (const targetId of source.cells[propertyId] ?? []) {
          if (!pending.has(targetId)) pending.set(targetId, needRow(targetId));
          const target = pending.get(targetId);
          target.cells[targetPropertyId] = [...(target.cells[targetPropertyId] ?? []), source.id];
        }
      }
      for (const target of pending.values()) writeRow(target, target.cells);
    }
    return needDatabase(id);
  }
  /**
   * Writes a row's cells and keeps the other side of each two-way relation in step: a link added here appears on the
   * related row, a removed one disappears there, and a related row whose side holds one link moves it here (its
   * previous row loses that link in turn).
   */
  function writeLinked(row, cells, options) {
    const definition = needDatabase(row.databaseId);
    const pending = new Map([[row.id, { row, cells: { ...cells } }]]);
    const load = id => {
      if (!pending.has(id)) { const other = needRow(id); pending.set(id, { row: other, cells: { ...other.cells } }); }
      return pending.get(id);
    };
    const without = (entry, propertyId, id) => {
      const rest = (entry.cells[propertyId] ?? []).filter(other => other !== id);
      if (rest.length) entry.cells[propertyId] = rest; else delete entry.cells[propertyId];
    };
    for (const property of definition.properties) {
      if (property.kind !== 'relation' || !property.pairedPropertyId || property.unavailable) continue;
      const before = row.cells[property.id] ?? [];
      const after = cells[property.id] ?? [];
      const pair = field(needDatabase(property.databaseId), property.pairedPropertyId);
      if (!pair) continue;
      for (const targetId of before.filter(id => !after.includes(id))) without(load(targetId), pair.id, row.id);
      for (const targetId of after.filter(id => !before.includes(id))) {
        const target = load(targetId);
        const current = target.cells[pair.id] ?? [];
        if (current.includes(row.id)) continue;
        if (!pair.multiple) for (const previous of current) if (previous !== row.id) without(load(previous), property.id, targetId);
        target.cells[pair.id] = pair.multiple ? [...current, row.id] : [row.id];
      }
    }
    for (const [id, entry] of pending) {
      if (id === row.id) writeRow(entry.row, entry.cells, options);
      else if (encode(entry.cells) !== encode(entry.row.cells)) writeRow(entry.row, entry.cells);
    }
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
      // The groups are a board's columns (its propertyId), else the groupBy groups; a relation's groups name rows
      relatedTitles: relationTitles(definition, projected.rows, projected.groups,
        view.kind === 'board' ? view.settings.propertyId : view.settings.groupBy),
      files: fileDetails(definition, projected.rows) };
  }
  function createRow({ databaseId, id, title, beforeRowId, position, cells = {} }) {
    const definition = needDatabase(databaseId);
    checkCapacity({ operation: 'createRow', databaseId });
    const at = beforeRowId === undefined ? position : rowPosition(databaseId, beforeRowId);
    const entry = createPage({ id, title, position: at, parentId: databaseId }, 'row');
    query('INSERT INTO workspace_rows (id, database_id, cells) VALUES (?, ?, ?)').run(entry.id, databaseId, '{}');
    const row = needRow(entry.id);
    writeLinked(row, checkCells(definition, cells, row.id), { bump: false });
    return needRow(entry.id);
  }
  function readAttachment(id) {
    const media = query('SELECT ' + attachmentFields + ' FROM workspace_attachments WHERE id = ?').get(id);
    requireValue(media, 'Attachment does not exist', 'NOT_FOUND');
    const bytes = fs.readFileSync(path.join(attachmentsDir, media.digest));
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
    fs.mkdirSync(attachmentsDir, { recursive: true });
    const destination = path.join(attachmentsDir, digest);
    if (!fs.existsSync(destination)) {
      const pending = path.join(attachmentsDir, '.' + randomUUID() + '.tmp');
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
    listTrash() { return trashEntries(); },
    purgeTrash({ deletionId }) { return transaction(db, () => purgeTrash(deletionId)); },
    editBlocks({ id, ifRevision, edits }) {
      requireValue(Array.isArray(edits), 'Block edits must be a list');
      return transaction(db, () => withDocument(id, (doc, entry) => {
        conflict(ifRevision === entry.revision, 'Page changed');
        const results = [];
        doc.transact(() => {
          const cleanup = edits.length ? staleChildCleanup(doc, () => children(id)) : undefined;
          for (const [index, edit] of edits.entries()) {
            requireValue(isObject(edit), `edits[${index}]: Invalid block edit`);
            const affected = edit.type === 'move' ? commentsFor(id).flatMap(comment => {
              const range = resolveRange(doc, comment.range);
              return range && [range.start.blockId, range.end.blockId].includes(edit.blockId) ? [[comment, range]] : [];
            }) : [];
            // どの編集が断られたかを、送った並びの番号で添える（Plus の中継の applyPageEdits と同じ）
            try { results.push(applyBlockEdit(doc, edit) ?? null); } catch (error) { throw withPath(error, `edits[${index}]`); }
            for (const [comment, range] of affected) {
              // A move rebuilds the XML element, so reattach ranges in the same SQLite transaction.
              try { comment.range = makeRange(doc, range); }
              catch (error) { if (error.code !== 'INVALID') throw error; }
              query('UPDATE workspace_comments SET data = ? WHERE id = ?').run(encode(comment), comment.id);
            }
          }
          cleanup?.();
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
    saveDatabase({ requestId, ...input }) {
      return once(requestId, 'saveDatabase', input, () => saveDefinition(input.id, input.properties, input.views, input.ifRevision));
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
      return { ...row, values, relatedTitles: relationTitles(definition, [{ values }]), files: fileDetails(definition, [{ values }]) };
    },
    updateRow({ requestId, ...input }) {
      return once(requestId, 'updateRow', input, () => {
        const { id, title, cells = {}, beforeRowId, position, ifVersion } = input;
        const row = needRow(id);
        conflict(row.version === ifVersion, 'Row changed');
        requireValue(isObject(cells), 'Invalid row patch');
        const next = checkCells(needDatabase(row.databaseId), { ...row.cells, ...cells }, id);
        if (title !== undefined) {
          requireValue(isText(title), 'Invalid row title');
          query('UPDATE workspace_pages SET title = ?, revision = revision + 1 WHERE id = ?').run(title, id);
        }
        const at = beforeRowId === undefined ? position : rowPosition(row.databaseId, beforeRowId, id);
        if (at !== undefined) place(id, row.databaseId, at);
        writeLinked(row, next);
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
    transaction: fn => transaction(db, fn),
    // Deletes a page subtree inside the caller's transaction (the move takes the moved pages away with the rest of its writes)
    deleteSubtree: id => deletePage(id),
    // Whether a deletion can still be restored here (the AI's restorePage goes to the place that has it)
    inTrash(deletionId) {
      ensureTrash();
      return Boolean(query('SELECT 1 FROM workspace_trash WHERE id = ?').get(deletionId));
    },
    // Turns relations into columns that can no longer be followed (their database moved away); the values stay
    cutRelations(id, propertyIds) {
      const definition = needDatabase(id);
      const properties = definition.properties.map(property => {
        if (!propertyIds.includes(property.id)) return property;
        const { pairedPropertyId: _pair, ...rest } = property;
        return { ...rest, unavailable: true };
      });
      query('UPDATE workspace_databases SET properties = ?, revision = revision + 1 WHERE id = ?').run(encode(properties), id);
    },
    moves: {
      get(id) {
        if (!movesReady) db.exec(WORKSPACE_MOVES_SCHEMA);
        movesReady = true;
        const row = query('SELECT data FROM workspace_moves WHERE id = ?').get(id);
        return row ? decode(row.data) : null;
      },
      put(id, record) {
        if (!movesReady) db.exec(WORKSPACE_MOVES_SCHEMA);
        movesReady = true;
        query('INSERT INTO workspace_moves (id, data) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data').run(id, encode(record));
      },
      list() {
        if (!movesReady) db.exec(WORKSPACE_MOVES_SCHEMA);
        movesReady = true;
        return query('SELECT id, data FROM workspace_moves').all().map(row => ({ ...decode(row.data), id: row.id }));
      },
    },
    // Visits the blocks of every page, including pages in the trash (they can still be restored).
    // Returns how many pages (or trash entries) could not be read: the caller must treat any skip as "not sure".
    // Used by the notetaker's voice-feature cleanup (core/voice/notes-voices.mjs) to find which files are still referenced.
    eachPageBlocks(visit) {
      let pages = 0, skipped = 0;
      const read = snapshot => {
        let doc;
        try { doc = createPageDocument(snapshot); visit(blocksOf(doc)); pages++; }
        catch { skipped++; }
        finally { doc?.destroy(); }
      };
      for (const row of query('SELECT snapshot FROM workspace_pages').iterate()) read(row.snapshot);
      ensureTrash();
      for (const row of query('SELECT payload FROM workspace_trash').iterate()) {
        let trash = null;
        try { trash = decode(row.payload); } catch { /* counted below */ }
        if (!Array.isArray(trash?.pages)) { skipped++; continue; }
        for (const entry of trash.pages) {
          if (typeof entry?.snapshot === 'string') read(fromBase64(entry.snapshot));
          else skipped++;
        }
      }
      return { pages, skipped };
    },
    commentsFor,
    importComment(comment) {
      query('INSERT INTO workspace_comments VALUES (?, ?, ?, ?)').run(comment.id, comment.pageId, comment.threadId, encode(comment));
    },
  } };
}
