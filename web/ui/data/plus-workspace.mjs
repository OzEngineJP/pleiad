import { blocksOf, createPageDocument } from '../../../core/workspace-data/document.mjs';
import { pageSync } from '../../../core/workspace-data/sync.mjs';

function rowValues({ cells, ...row }) {
  return { ...row, values: Object.fromEntries(Object.entries(cells).map(([id, value]) => [id, { value }])) };
}

function projectDatabaseView(database, view, rows) {
  const columns = view.settings.columns ?? ['title', ...database.properties.map(({ id }) => id)];
  const groupBy = view.settings.groupBy ?? (view.kind === 'board' ? view.settings.propertyId : undefined);
  const groups = new Map();
  const relatedTitles = Object.fromEntries(rows.map(row => [row.id, row.title]));
  const projected = rows.map(raw => {
    const row = rowValues(raw);
    if (groupBy) {
      const value = row.values[groupBy]?.value ?? null;
      const key = JSON.stringify(value);
      if (!groups.has(key)) groups.set(key, { value, rowIds: [] });
      groups.get(key).rowIds.push(row.id);
    }
    if (view.kind === 'calendar') row.date = row.values[view.settings.propertyId]?.value ?? null;
    return row;
  });
  return { database, view, columns, rows: projected, groups: [...groups.values()], relatedTitles, nextOffset: null };
}

/** @param {ReturnType<import('../../transport.mjs').createPlusBrowserTransport>} app */
export function createPlusWorkspaceReader(app) {
  async function pageDocument(metadata, options) {
    const { snapshot, databaseViews, ...page } = metadata;
    const { scope } = await app.loadScope();
    const doc = createPageDocument();
    const sync = pageSync({ doc, scope: { ...scope, pageId: page.id, generation: page.generation }, transport: {
      authorize: body => app.syncRequest('authorize', body, options),
      exchange: body => app.syncRequest('exchange', body, options),
    } });
    try {
      await sync.sync();
      if ([...doc.share.keys()].some(name => name !== 'default')) {
        throw Object.assign(new Error('Unsupported page document'), { code: 'FORBIDDEN' });
      }
      const blocks = blocksOf(doc, { includeEmptyText: true }).map((block, index) => ({
        ...block, attrs: { ...block.attrs, blockId: block.attrs?.blockId ?? 'legacy-' + index },
      }));
      for (const { blockId, databaseId, viewId, position, inline, fullPage } of databaseViews ?? []) {
        if (fullPage || blocks.some(block => block.attrs.blockId === blockId)) continue;
        blocks.splice(position, 0, { type: 'databaseView', attrs: {
          blockId, databaseId, viewId, display: inline ? 'inline' : 'linked',
        }, content: [] });
      }
      return { ...page, blocks };
    } finally {
      sync.close({ discard: true });
      doc.destroy();
    }
  }

  return {
    readOnly: true,
    /**
     * @param {string} operation
     * @param {Record<string, unknown>} input
     * @param {{ signal?: AbortSignal }} options
     */
    async requestWorkspace(operation, input, options = {}) {
      const send = (name, data) => app.workspaceRequest(name, data, options);
      if (operation === 'search') {
        const query = String(input.text ?? '').trim().toLocaleLowerCase();
        const pages = await send('listPages', {});
        return pages.filter(page => page.kind !== 'row' && page.title.toLocaleLowerCase().includes(query))
          .map(({ id, title }) => ({ pageId: id, blockId: null, title, text: title, source: 'title' }));
      }
      if (operation === 'resolveView' || operation === 'getView') {
        const first = await send(operation, input);
        const { view, rows, nextOffset } = first;
        const database = await send('getDatabase', { id: input.databaseId ?? rows[0]?.databaseId ?? first.databaseId });
        let offset = nextOffset;
        while (offset !== null && offset !== undefined) {
          const next = await send(operation, { ...input, offset });
          rows.push(...next.rows);
          offset = next.nextOffset;
        }
        return projectDatabaseView(database, view, rows);
      }
      const result = await send(operation, input);
      if (operation === 'getPage') return pageDocument(result, options);
      if (operation === 'getRow') return { ...rowValues(result), relatedTitles: {} };
      if (operation === 'getAttachment') return { ...result, bytes: result.content };
      return result;
    },
  };
}
