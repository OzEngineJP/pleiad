import { randomUUID } from 'node:crypto';
import { posix } from 'node:path';
import { blocksOf, createPageDocument, insertBlock, snapshotOf, validateDocument, validateRange } from './document.mjs';
import { field, cellValue, normalizeProperty, normalizeView, typeEnvironment, validateCells } from '../workspace-data-core/database.mjs';
import { parseMarkdown, writeMarkdown } from './markdown.mjs';
import { derivedId } from './move.mjs';
import { fromBase64, isId, isIndex, isObject, isText, requireValue, toBase64, unique, WorkspaceError } from '../workspace-data-core/validation.mjs';

const packageFormat = 'pleiad-workspace';
const writable = new Set(['text', 'number', 'select', 'multi_select', 'date', 'person', 'boolean', 'url']);
const nestedBlocks = function* (blocks) {
  for (const block of blocks) { yield block; yield* nestedBlocks(block.content ?? []); }
};
const isoTimestamp = value => typeof value === 'string' && value === new Date(Date.parse(value) || 0).toISOString();
const sorted = (a, b) => a.position - b.position || a.id.localeCompare(b.id);

export function parseCsv(source) {
  requireValue(isText(source), 'Invalid CSV');
  const text = source.replace(/^\uFEFF/, '');
  const rows = [];
  let row = [], cell = '', state = 'start';
  function finishCell() { row.push(cell); cell = ''; state = 'start'; }
  function finishRow() { finishCell(); rows.push(row); row = []; }
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (state === 'quoted') {
      if (char !== '"') cell += char;
      else if (text[i + 1] === '"') { cell += '"'; i++; }
      else state = 'closed';
    } else if (char === ',' || char === '\r' || char === '\n') {
      if (char === ',') finishCell();
      else { if (char === '\r' && text[i + 1] === '\n') i++; finishRow(); }
    } else if (char === '"' && state === 'start') state = 'quoted';
    else {
      requireValue(state !== 'closed' && char !== '"', 'Unexpected CSV quote on record ' + (rows.length + 1));
      cell += char;
      state = 'plain';
    }
  }
  requireValue(state !== 'quoted', 'Unclosed CSV quote');
  if (state !== 'start' || row.length) finishRow();
  return rows;
}

export function writeCsv(rows) {
  return rows.map(row => row.map(value => {
    // Quoting alone does not stop spreadsheet programs from running cell expressions.
    const raw = typeof value === 'string' && /^(?:\s*[=+\-@]|[\t\r\n])/u.test(value) ? "'" + value : String(value ?? '');
    return '"' + raw.replaceAll('"', '""') + '"';
  }).join(',')).join('\r\n') + (rows.length ? '\r\n' : '');
}

function readCsvCell(property, value) {
  if (!value) return null;
  switch (property.kind) {
    case 'number':
      requireValue(/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim()), 'Expected a number');
      return cellValue(property, Number(value));
    case 'boolean': {
      requireValue(/^(true|false|1|0)$/i.test(value), 'Expected true, false, 1 or 0');
      return /^(true|1)$/i.test(value);
    }
    case 'date': return cellValue(property, value.includes('T') ? { instant: value, timeZone: 'UTC' } : { date: value });
    case 'select':
    case 'multi_select': {
      const labels = property.kind === 'select' ? [value] : JSON.parse(value);
      requireValue(Array.isArray(labels), 'Expected an array of option labels');
      const ids = labels.map(label => {
        const option = property.options.find(option => option.label === label || option.id === label);
        requireValue(option, 'Unknown option: ' + label);
        return option.id;
      });
      return property.kind === 'select' ? ids[0] : cellValue(property, ids);
    }
    default: return cellValue(property, value);
  }
}

function csvValue(property, value) {
  if (value == null) return '';
  if (value?.error) return '';
  if (property.kind === 'select' || property.kind === 'multi_select') {
    const label = id => property.options.find(option => option.id === id)?.label ?? id;
    return Array.isArray(value) ? JSON.stringify(value.map(label)) : label(value);
  }
  return Array.isArray(value) ? JSON.stringify(value) : value?.date ?? value?.instant ?? value;
}

function records(database, csv, mapping) {
  const [headers, ...lines] = parseCsv(csv);
  requireValue(headers?.length, 'CSV header is required');
  requireValue(mapping === undefined || (Array.isArray(mapping) && mapping.length === headers.length), 'Mapping must match CSV columns');
  const columns = mapping ?? headers.map(name => {
    const exact = database.properties.filter(property => property.name === name && writable.has(property.kind));
    if (name === 'Title' || name === 'title') return 'title';
    requireValue(exact.length === 1, 'Map CSV column explicitly: ' + name);
    return exact[0].id;
  });
  requireValue(unique(columns.filter(id => id !== null)), 'Duplicate CSV mapping');
  const descriptors = columns.map(id => {
    if (id === null) return null;
    const property = field(database, id);
    requireValue(property && writable.has(property.kind), 'CSV column cannot be written: ' + id);
    return property;
  });
  const rows = [], errors = [];
  lines.forEach((line, i) => {
    const record = i + 2;
    if (line.length !== headers.length) { errors.push({ record, message: 'Wrong number of columns' }); return; }
    let title = '';
    const cells = {};
    line.forEach((value, j) => {
      const property = descriptors[j];
      if (property?.id === 'title') title = value;
      else if (property) {
        try { cells[property.id] = readCsvCell(property, value); }
        catch (error) { errors.push({ record, column: j + 1, message: error.message }); }
      }
    });
    rows.push({ title, cells });
  });
  return { headers, columns, rows, errors };
}

function pageOrder(pages) {
  const children = new Map();
  const ids = new Set(pages.map(page => page.id));
  for (const page of pages) {
    requireValue(page.parentId === null || ids.has(page.parentId), 'Missing parent page');
    if (!children.has(page.parentId)) children.set(page.parentId, []);
    children.get(page.parentId).push(page);
  }
  for (const childrenOfPage of children.values()) childrenOfPage.sort(sorted);
  const ordered = [], next = [...(children.get(null) ?? [])].reverse();
  while (next.length) {
    const page = next.pop();
    ordered.push(page);
    const siblings = children.get(page.id) ?? [];
    for (let i = siblings.length - 1; i >= 0; i--) next.push(siblings[i]);
  }
  requireValue(ordered.length === pages.length, 'Cyclic page hierarchy');
  return ordered;
}

function inventory(bundle) {
  requireValue(isObject(bundle) && bundle.format === packageFormat && bundle.version === 1, 'Unsupported workspace transfer format');
  const collections = ['pages', 'databases', 'rows', 'comments', 'attachments'];
  for (const key of collections) {
    const items = bundle[key];
    requireValue(Array.isArray(items) && items.every(item => isObject(item) && isId(item.id))
      && unique(items.map(item => item.id)), 'Invalid exported ' + key);
  }
  const pages = pageOrder(bundle.pages);
  const databases = new Map(bundle.databases.map(db => [db.id, db]));
  const rows = new Map(bundle.rows.map(row => [row.id, row]));
  const attachments = new Set(bundle.attachments.map(attachment => attachment.id));
  const byId = new Map(pages.map(page => [page.id, page]));
  const dangling = new Set();
  const externalIds = bundle.externalIds ?? [];
  requireValue(Array.isArray(externalIds) && unique(externalIds) && externalIds.every(id => isId(id)
    && !byId.has(id) && !attachments.has(id)), 'Invalid external references');
  const declared = new Set(externalIds);
  for (const page of pages) {
    requireValue(isText(page.title) && isIndex(page.position) && ['page', 'database', 'row'].includes(page.kind)
      && typeof page.inline === 'boolean' && (!page.inline || (page.kind === 'database' && page.parentId))
      && isoTimestamp(page.createdAt) && isoTimestamp(page.updatedAt), 'Invalid exported page');
    requireValue((page.kind === 'database') === databases.has(page.id) && (page.kind === 'row') === rows.has(page.id), 'Missing page data');
    const doc = createPageDocument(fromBase64(page.snapshot));
    try {
      validateDocument(doc);
      for (const block of nestedBlocks(blocksOf(doc))) {
        const { pageId, databaseId, attachmentId } = block.attrs ?? {};
        if (block.type === 'childPage' && !byId.has(pageId)) dangling.add(pageId);
        if (block.type === 'databaseView' && !databases.has(databaseId)) dangling.add(databaseId);
        if (['image', 'file'].includes(block.type) && attachmentId && !attachments.has(attachmentId)) dangling.add(attachmentId);
      }
    } finally { doc.destroy(); }
  }
  const definitions = new Map();
  for (const db of bundle.databases) {
    requireValue(byId.get(db.id)?.kind === 'database' && Array.isArray(db.properties) && Array.isArray(db.views), 'Invalid exported database');
    const properties = db.properties.map(input => {
      const property = normalizeProperty(input);
      if (property.kind === 'relation' && !databases.has(property.databaseId)) {
        requireValue(declared.has(property.databaseId), 'Missing exported database');
        dangling.add(property.databaseId);
        property.unavailable = true;
      }
      return property;
    });
    requireValue(unique(properties.map(property => property.id)), 'Duplicate exported database property');
    definitions.set(db.id, { ...db, properties });
  }
  const describe = typeEnvironment(id => definitions.get(id));
  for (const definition of definitions.values()) {
    for (const property of definition.properties) describe(definition, property.id);
    const views = definition.views.map(view => normalizeView(definition, view, describe));
    requireValue(unique(views.map(view => view.id)), 'Duplicate exported view');
  }
  for (const row of bundle.rows) {
    requireValue(byId.get(row.id)?.kind === 'row' && byId.get(row.id).parentId === row.databaseId
      && databases.has(row.databaseId) && isObject(row.cells), 'Invalid exported row');
    const definition = definitions.get(row.databaseId);
    const localCells = Object.fromEntries(Object.entries(row.cells).map(([id, value]) => [id,
      field(definition, id)?.kind === 'relation' && Array.isArray(value) ? value.filter(target => {
        if (rows.has(target)) return true;
        requireValue(declared.has(target), 'Missing exported row reference');
        dangling.add(target);
        return false;
      }) : value,
    ]));
    validateCells(definition, localCells, id => rows.get(id));
  }
  let bytes = 0;
  for (const attachment of bundle.attachments) {
    requireValue(byId.has(attachment.pageId) && isText(attachment.name) && attachment.name.trim()
      && isText(attachment.mediaType) && /^[\w.+-]+\/[\w.+-]+$/.test(attachment.mediaType), 'Invalid exported attachment');
    const size = fromBase64(attachment.bytes).length;
    requireValue(attachment.size === undefined || attachment.size === size, 'Invalid attachment size');
    bytes += size;
  }
  const comments = new Map(bundle.comments.map(comment => [comment.id, comment]));
  for (const comment of comments.values()) {
    const thread = comments.get(comment.threadId);
    requireValue(byId.has(comment.pageId) && (comment.threadId === null || (thread?.pageId === comment.pageId && thread.threadId === null))
      && isText(comment.body) && isText(comment.author) && isoTimestamp(comment.createdAt)
      && (comment.resolvedAt === null || isoTimestamp(comment.resolvedAt))
      && (comment.blockId === null || isId(comment.blockId)), 'Invalid exported comment');
    validateRange(comment.range);
  }
  return { pages, databases: definitions, rows, dangling, bytes };
}

function remapSnapshot(snapshot, pageIds, attachmentIds) {
  const doc = createPageDocument(fromBase64(snapshot));
  function visit(fragment) {
    for (const element of fragment.toArray()) {
      if (typeof element.toArray !== 'function') continue;
      const keys = element.nodeName === 'childPage' ? [['pageId', pageIds]]
        : element.nodeName === 'databaseView' ? [['databaseId', pageIds]]
        : ['image', 'file'].includes(element.nodeName) ? [['attachmentId', attachmentIds]] : [];
      for (const [key, ids] of keys) {
        const target = ids.get(element.getAttribute(key));
        if (target) element.setAttribute(key, target);
      }
      visit(element);
    }
  }
  try {
    doc.transact(() => visit(doc.getXmlFragment('default')));
    return snapshotOf(doc);
  } finally { doc.destroy(); }
}

function virtualPath(name) {
  return isText(name) && name.split('/').every(part => part && part !== '.' && part !== '..')
    && !/[:\\?#\r\n\t]/.test(name);
}

export function workspaceTransfer(service) {
  const store = service.transfer;
  function exportWorkspace({ pageIds, includeDependencies = false } = {}) {
    requireValue(pageIds === undefined || (Array.isArray(pageIds) && unique(pageIds) && pageIds.every(isId)), 'Invalid export selection');
    requireValue(typeof includeDependencies === 'boolean', 'Invalid export scope');
    const queue = [], seen = new Set(), expanded = new Set(), references = new Set();
    function include(id, tree = true) {
      const branch = [id];
      while (branch.length) {
        const next = branch.pop();
        if (!seen.has(next)) { seen.add(next); queue.push(next); }
        if (tree && !expanded.has(next)) {
          expanded.add(next);
          for (const child of store.children(next)) branch.push(child.id);
        }
      }
    }
    function includeIfPresent(id) {
      references.add(id);
      if (!includeDependencies || expanded.has(id)) return;
      try { store.page(id); include(id); }
      catch (error) { if (error.code !== 'NOT_FOUND') throw error; }
    }
    function attachment(id) {
      references.add(id);
      if (attachments.has(id)) return;
      try {
        const item = service.getAttachment({ id });
        if (!seen.has(item.pageId) && !includeDependencies) return;
        attachments.set(id, item);
        include(item.pageId, false);
      } catch (error) { if (error.code !== 'NOT_FOUND') throw error; }
    }
    for (const id of pageIds ?? store.children(null).map(page => page.id)) include(id);
    const pages = [], databases = [], rows = [], comments = [], attachments = new Map();
    for (let i = 0; i < queue.length; i++) {
      const id = queue[i];
      const { blocks, attachments: owned, vector: _vector, ...page } = service.getPage({ id });
      pages.push(page);
      comments.push(...store.commentsFor(id));
      for (const item of owned) attachment(item.id);
      if (page.kind === 'row') {
        include(page.parentId, false);
        const row = service.getRow({ id });
        rows.push(row);
        for (const property of store.database(row.databaseId).properties) {
          if (property.kind === 'relation') for (const target of row.cells[property.id] ?? []) includeIfPresent(target);
        }
      }
      if (page.kind === 'database') {
        const definition = service.getDatabase({ id });
        databases.push(definition);
        for (const property of definition.properties) if (property.kind === 'relation') includeIfPresent(property.databaseId);
      }
      for (const block of nestedBlocks(blocks)) {
        if (block.type === 'childPage') includeIfPresent(block.attrs.pageId);
        if (block.type === 'databaseView') includeIfPresent(block.attrs.databaseId);
        if (['image', 'file'].includes(block.type) && block.attrs.attachmentId) attachment(block.attrs.attachmentId);
      }
    }
    const exportedPages = pages.map(page => seen.has(page.parentId) ? page : { ...page, parentId: null, inline: false });
    return { format: packageFormat, version: 1, pages: pageOrder(exportedPages), databases, rows, comments,
      attachments: [...attachments.values()], externalIds: [...references].filter(id => !seen.has(id) && !attachments.has(id)) };
  }

  function previewWorkspace({ bundle }) {
    const { pages, dangling, bytes } = inventory(bundle);
    return { pages: pages.length, databases: bundle.databases.length, rows: bundle.rows.length,
      comments: bundle.comments.length, attachments: bundle.attachments.length, attachmentBytes: bytes, dangling: [...dangling] };
  }

  /** With a request ID the new page IDs come from it (derivedId), so a caller that lost the answer can still name what it wrote. */
  function importWorkspace({ bundle, parentId = null, requestId }) {
    return store.once(requestId, 'importWorkspace', { bundle, parentId }, () => {
      const { pages, databases, rows, dangling } = inventory(bundle);
      const pageIds = new Map(pages.map(page => [page.id, requestId === undefined ? randomUUID() : derivedId(requestId, page.id)]));
      const attachmentIds = new Map(bundle.attachments.map(item => [item.id, randomUUID()]));
      const outside = new Map([...dangling].map(id => [id, randomUUID()]));
      const pageLinks = new Map([...outside, ...pageIds]);
      const attachmentLinks = new Map([...outside, ...attachmentIds]);
      const commentIds = new Map(bundle.comments.map(item => [item.id, randomUUID()]));
      const mapped = (ids, id) => { requireValue(ids.has(id), 'Missing exported reference: ' + id); return ids.get(id); };
      const rootIds = [];
      for (const page of pages) {
        const id = pageIds.get(page.id);
        const parent = page.parentId === null ? parentId : pageIds.get(page.parentId);
        const input = { id, title: page.title, parentId: parent };
        const snapshot = remapSnapshot(page.snapshot, pageLinks, attachmentLinks);
        if (page.kind === 'row') {
          store.createRow({ ...input, databaseId: parent });
          store.withDocument(id, (_, entry) => {
            const doc = createPageDocument(snapshot);
            try { store.persistDocument(doc, entry); } finally { doc.destroy(); }
          });
        } else {
          store.createPage(input, page.kind, page.inline, snapshot);
          if (page.kind === 'database') store.createEmptyDatabase(id);
        }
        if (page.parentId === null) rootIds.push(id);
        store.restoreTimestamps(id, page.createdAt, page.updatedAt);
      }
      for (const definition of databases.values()) {
        const properties = definition.properties.map(property => property?.kind === 'relation'
          ? { ...property, databaseId: mapped(pageIds.has(property.databaseId) ? pageIds : outside, property.databaseId) } : property);
        const relationIds = new Set(properties.filter(property => property?.kind === 'relation').map(property => property.id));
        const views = definition.views.map(view => ({
          ...view, settings: { ...view.settings, filters: view.settings?.filters?.map(filter => {
            if (!relationIds.has(filter.propertyId) || filter.value === undefined) return filter;
            const remap = id => pageIds.get(id) ?? outside.get(id) ?? id;
            return { ...filter, value: Array.isArray(filter.value) ? filter.value.map(remap) : remap(filter.value) };
          }) },
        }));
        store.stageDefinition(pageIds.get(definition.id), properties, views);
      }
      for (const id of databases.keys()) store.validateDefinition(pageIds.get(id));
      for (const row of rows.values()) {
        const definition = databases.get(row.databaseId);
        const relationIds = new Set(definition.properties.filter(property => property.kind === 'relation').map(property => property.id));
        const fileIds = new Set(definition.properties.filter(property => property.kind === 'file').map(property => property.id));
        // A file cell follows its attachments to their new ids (a file that did not come along is left out)
        const cells = Object.fromEntries(Object.entries(row.cells).map(([id, value]) =>
          [id, relationIds.has(id) && Array.isArray(value) ? value.filter(target => !outside.has(target)).map(target => mapped(pageIds, target))
            : fileIds.has(id) && Array.isArray(value) ? value.filter(target => attachmentIds.has(target)).map(target => attachmentIds.get(target)) : value]));
        store.importCells(pageIds.get(row.id), cells);
      }
      for (const item of bundle.attachments) store.putAttachment({ ...item, id: attachmentIds.get(item.id), pageId: pageIds.get(item.pageId) });
      for (const comment of [...bundle.comments].sort((a, b) => Number(a.threadId !== null) - Number(b.threadId !== null))) {
        store.importComment({ ...comment, id: commentIds.get(comment.id), pageId: pageIds.get(comment.pageId),
          threadId: comment.threadId === null ? null : commentIds.get(comment.threadId) });
      }
      return { rootIds, pageIds: Object.fromEntries(pageIds) };
    });
  }

  function exportMarkdown(options = {}) {
    if (options.databaseId !== undefined) {
      const { properties, rows } = viewMatrix(options);
      return { markdown: properties.length ? writeMarkdown([{ type: 'markdownTable', attrs: {
        header: properties.map(property => property.name), rows: rows.map(row => row.map(value => String(value ?? ''))),
        align: properties.map(() => null),
      } }]) : '' };
    }
    const bundle = exportWorkspace(options);
    const paths = new Map();
    const rowsById = new Map(bundle.rows.map(row => [row.id, row]));
    const databases = new Set(bundle.databases.map(database => database.id));
    for (const page of bundle.pages) {
      const parent = paths.get(page.parentId);
      paths.set(page.id, posix.join(parent ? posix.dirname(parent) : '', page.id, 'index.md'));
    }
    const files = {};
    const attachments = {};
    for (const page of bundle.pages) {
      const path = paths.get(page.id);
      const relative = target => posix.relative(posix.dirname(path), target);
      const doc = createPageDocument(fromBase64(page.snapshot));
      try {
        files[path] = '# ' + page.title.replace(/\r?\n/g, ' ') + '\n\n' + writeMarkdown(blocksOf(doc), {
          pageLink: id => paths.has(id) ? relative(paths.get(id)) : 'pleiad-page:' + id,
          attachmentLink: id => relative('attachments/' + id),
          renderDatabase: ({ databaseId, viewId }) => {
            if (!databases.has(databaseId)) return null;
            const definition = store.database(databaseId);
            if (!definition.views.some(view => view.id === viewId)) return null;
            const { properties, rows } = viewMatrix({ databaseId, viewId }, rowsById, databases);
            return properties.length ? { type: 'markdownTable', attrs: {
              header: properties.map(property => property.name), rows: rows.map(row => row.map(value => String(value ?? ''))),
              align: properties.map(() => null),
            } } : null;
          },
        });
      } finally { doc.destroy(); }
    }
    for (const item of bundle.attachments) attachments['attachments/' + item.id] = item;
    return { files, attachments, manifest: bundle };
  }

  function viewMatrix({ databaseId, viewId, offset, limit, allRows }, includedRows, includedDatabases) {
    const { database, view, columns, rows } = includedRows
      ? store.projectExportView(databaseId, viewId, includedRows, includedDatabases)
      : service.getView({ databaseId, viewId, offset, limit, allRows });
    const properties = columns.map(id => {
      const property = field(database, id);
      return id === 'title' && view.settings.titleName ? { ...property, name: view.settings.titleName } : property;
    });
    const nameOf = id => {
      if (includedRows) return includedRows.get(id)?.title ?? '';
      try { return service.getRow({ id }).title; }
      catch (error) { if (error.code !== 'NOT_FOUND') throw error; return ''; }
    };
    const matrix = rows.map(row => properties.map(property => {
      const cell = row.values[property.id];
      const value = property.kind === 'relation' && Array.isArray(cell?.value) ? cell.value.map(nameOf) : cell?.value;
      return csvValue(property, value);
    }));
    return { columns, properties, rows: matrix };
  }

  function importMarkdown({ title, markdown, parentId = null, requestId, files, attachments = {}, manifest }) {
    if (manifest !== undefined) return importWorkspace({ bundle: manifest, parentId, requestId });
    return store.once(requestId, 'importMarkdown', { title, markdown, parentId, files, attachments }, () => {
      if (files === undefined) {
        const page = store.createPage({ title, parentId });
        store.withDocument(page.id, (doc, entry) => {
          for (const block of parseMarkdown(markdown)) insertBlock(doc, block);
          store.persistDocument(doc, entry);
        });
        return { rootIds: [page.id] };
      }
      requireValue(isObject(files) && isObject(attachments), 'Invalid Markdown folder');
      const entries = Object.entries(files).sort(([a], [b]) => a.split('/').length - b.split('/').length || a.localeCompare(b));
      requireValue(entries.every(([path, source]) => virtualPath(path) && /\.md$/i.test(path) && isText(source))
        && Object.keys(attachments).every(virtualPath), 'Invalid Markdown path');
      const pages = new Map(), rootIds = [];
      const directories = new Map();
      const indexes = new Map();
      for (const [path, source] of entries) {
        if (posix.basename(path).toLowerCase() !== 'index.md') continue;
        const directory = posix.dirname(path);
        requireValue(!indexes.has(directory), 'Duplicate Markdown folder index');
        indexes.set(directory, { path, source });
      }
      const heading = source => /^# ([^\r\n]+)(?:\r?\n|$)/.exec(source)?.[1];
      function addPage(title, parent) {
        const page = store.createPage({ title, parentId: parent?.id ?? parentId });
        if (!parent) rootIds.push(page.id);
        return page;
      }
      function ensureDirectory(directory) {
        if (directories.has(directory)) return directories.get(directory);
        const index = indexes.get(directory);
        if (directory === '.' && !index) return undefined;
        const parent = directory === '.' ? undefined : ensureDirectory(posix.dirname(directory));
        const page = addPage((index && heading(index.source)) ?? (directory === '.' ? 'index' : posix.basename(directory)), parent);
        directories.set(directory, page);
        if (index) pages.set(index.path, page);
        return page;
      }
      for (const [path, source] of entries) {
        const directory = posix.dirname(path);
        const parent = ensureDirectory(directory);
        if (indexes.get(directory)?.path !== path) {
          pages.set(path, addPage(heading(source) ?? posix.basename(path, posix.extname(path)), parent));
        }
      }
      for (const [path, source] of entries) {
        const page = pages.get(path);
        const imported = new Map();
        const resolve = url => {
          const target = posix.normalize(posix.join(posix.dirname(path), url));
          if (pages.has(target)) return { pageId: pages.get(target).id };
          if (!Object.hasOwn(attachments, target)) return null;
          if (!imported.has(target)) {
            const item = attachments[target];
            requireValue(isObject(item), 'Invalid Markdown attachment');
            imported.set(target, store.putAttachment({ pageId: page.id, name: item.name ?? posix.basename(target),
              mediaType: item.mediaType, bytes: item.bytes }).id);
          }
          return { attachmentId: imported.get(target) };
        };
        store.withDocument(page.id, (doc, entry) => {
          const body = source.replace(/^# [^\r\n]+(?:\r?\n|$)\s*/, '');
          for (const block of parseMarkdown(body, resolve)) insertBlock(doc, block);
          store.persistDocument(doc, entry);
        });
      }
      return { rootIds, files: Object.fromEntries([...pages].map(([path, page]) => [path, page.id])) };
    });
  }

  return {
    exportWorkspace, previewWorkspace, importWorkspace, exportMarkdown, importMarkdown,
    previewCsv({ databaseId, csv, mapping, headersOnly = false }) {
      const definition = service.getDatabase({ id: databaseId });
      if (headersOnly) {
        const [headers] = parseCsv(csv);
        requireValue(headers?.length, 'CSV header is required');
        return { headers };
      }
      return records(definition, csv, mapping);
    },
    importCsv({ databaseId, csv, mapping, requestId, ifRevision }) {
      return store.once(requestId, 'importCsv', { databaseId, csv, mapping, ifRevision }, () => {
        const definition = service.getDatabase({ id: databaseId });
        requireValue(ifRevision === undefined || definition.revision === ifRevision, 'Database changed', 'CONFLICT');
        const preview = records(definition, csv, mapping);
        if (preview.errors.length) throw new WorkspaceError('INVALID', 'CSV validation failed at record ' + preview.errors[0].record + ': ' + preview.errors[0].message);
        return { rowIds: preview.rows.map(row => store.createRow({ databaseId, ...row }).id) };
      });
    },
    exportCsv(input) {
      const { columns, properties, rows } = viewMatrix(input);
      return { csv: writeCsv([properties.map(property => property.name), ...rows]), columns };
    },
  };
}
