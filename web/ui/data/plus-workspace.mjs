import { personStorage } from '../../person-storage.mjs';
import { createPlusStorageOperations, storageOperations, storagePath } from '../../../core/plus/storage.mjs';
import { collabSubscriber, createLiveDatabases, createLivePages, databaseSubscriber } from '../../../core/plus/live-page.mjs';
import { rememberBrowserChoice } from '../../pc-app-handoff.mjs';
import { validDisplayName } from '../../plus-profile.mjs';
import { WorkspaceRelayError, capabilitiesFor, createPlusWorkspaceOperations, failureOf, openPageDocument, pageBlocks, pagesCapabilities,
  scheduledForDeletion, unsupportedOperations, workspaceKey, workspaceList, writeOperations } from '../../../core/plus/workspace-operations.mjs';

/**
 * Whether the workspace this page loaded in is scheduled for deletion. Plus refuses every write there, so the reader is made
 * read-only (the screen then shows no entry that could only fail). The page reloads to change workspace, so asking once is enough.
 * A session that cannot be read answers false: the entries stay, and Plus's own refusal still names the reason (READ_ONLY).
 * @param {{ loadSession: () => Promise<{ tenant?: { deleteAt?: string } }> }} app
 */
export async function deletionScheduled(app) {
  try { return scheduledForDeletion((await app.loadSession()).tenant); } catch { return false; }
}

// Plus returns a calculated column's failure (a formula dividing by zero) in errors[propertyId] = {code, message};
// the screen reads it as the local store gives it, {value: null, error} in that cell.
function rowValues({ cells, errors = {}, ...row }) {
  const values = Object.fromEntries(Object.entries(cells).map(([id, value]) => [id, { value }]));
  for (const [id, error] of Object.entries(errors)) values[id] = { value: null, error };
  return { ...row, values };
}

/**
 * The names of the people in the rows' user columns. A member Plus names no display name for (left the workspace, or
 * not resolved) maps to '' so the screen shows "メンバー" rather than their raw id
 */
function peopleNames(database, rows, people) {
  // A name that is only the value again (the host's fallback for someone it cannot name, or a name typed into the
  // column before it held ids) is left out: the screen keeps a typed name and shows "メンバー" for an id
  const echoed = new Set(Object.entries(people).filter(([id, person]) => person.displayName?.trim() === id).map(([id]) => id));
  const names = Object.fromEntries(Object.entries(people).filter(([id]) => !echoed.has(id)).map(([id, person]) => [id, person.displayName?.trim() ?? '']));
  const columns = (database?.properties ?? []).filter(property => ['person', 'created_by', 'updated_by'].includes(property.kind));
  for (const row of rows) for (const property of columns) {
    const value = row.values?.[property.id]?.value;
    if (typeof value === 'string' && value && !echoed.has(value) && !Object.hasOwn(names, value)) names[value] = '';
  }
  return names;
}

/**
 * relatedTitles: the titles Plus returns for the related rows the reader can read (rows of other databases too), with the rows'
 * own titles (a relation to the same database). files: the file cells' attachments, {id: {id, name, mediaType, size}}
 */
function projectDatabaseView(database, view, rows, { relatedTitles: titles = {}, files = {}, people = {} } = {}) {
  const columns = view.settings.columns ?? ['title', ...database.properties.map(({ id }) => id)];
  // A board's columns follow its column setting (its groupBy makes lanes, which the screen draws from the rows), as in projectView
  const groupBy = view.kind === 'board' ? view.settings.propertyId : view.settings.groupBy;
  const groups = new Map();
  const names = peopleNames(database, rows.map(rowValues), people);
  const relatedTitles = { ...names, ...titles, ...Object.fromEntries(rows.map(row => [row.id, row.title])) };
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
  return { database, view, columns, rows: projected, groups: [...groups.values()], relatedTitles, files, nextOffset: null };
}

/**
 * The pages of a Plus workspace as the screen reads them (and, when the transport says it is writable, writes them).
 * Reads are assembled here; writes come from core/plus/workspace-operations.mjs, the same code the desktop host relay uses.
 * @param {ReturnType<import('../../transport.mjs').createPlusBrowserTransport>} app
 *   `writable: true` on the transport opens the writes. Without it the reader is read-only (the screen hides every write entry).
 * @param {{ location?: Pick<Location, 'href' | 'assign'>, fetch?: typeof fetch, readOnly?: boolean, personalCleanup?: boolean, WebSocket?: typeof WebSocket | null }} [options]
 *   location: where the address is changed to switch workspace; fetch: sends the attachment upload (the same origin, with the session);
 *   readOnly: true opens no write even on a writable transport (a workspace scheduled for deletion, which refuses every write);
 *   WebSocket: listens to collab for the changes other screens save (null turns the live pages off)
 */
export function createPlusWorkspaceReader(app, { location = globalThis.location, fetch: sendHttp = (...args) => globalThis.fetch(...args),
  readOnly = false, personalCleanup = false, WebSocket: Socket = globalThis.WebSocket } = {}) {
  const writable = app.writable === true && !readOnly;
  // The databases the views read, by id: a row read alone (getRow) finds its user columns here
  const columnsOf = new Map();

  /** The same list as /session: what the browser already knows about the account, so no extra request. */
  async function loadAccount() {
    const { account, tenant } = await app.loadSession();
    if (!tenant || !Array.isArray(account?.tenants)) throw Object.assign(new Error('Plus workspace unavailable'), { code: 'FORBIDDEN' });
    return { account, tenant, uid: account.uid ?? account.accountId ?? '' };
  }

  async function pageDocument(metadata, options) {
    const { snapshot, databaseViews, ...page } = metadata;
    const { doc, close } = await openPageDocument(app, page, options);
    try {
      // databaseViews は、共同編集の複製（live）が同じ位置にビューを差し込むために残す
      return { ...page, ...(databaseViews ? { databaseViews } : {}), blocks: pageBlocks(doc, databaseViews) };
    } finally {
      close();
    }
  }

  /** A page-sharing / attachment route of Plus: the same handler as the desktop's, sent with the browser session and its CSRF token. */
  async function sharingRequest(method, path, body, { signal } = {}) {
    const { csrf } = await app.loadScope();
    signal?.throwIfAborted();
    const response = await sendHttp('/session' + path, {
      method, credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal,
      headers: { 'X-CSRF-Token': csrf, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const json = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = json.error ?? json;
      throw Object.assign(new Error(error.message ?? 'Plus request failed'), { code: error.code, status: response.status, quota: error.quota });
    }
    return json;
  }

  /**
   * Storage usage (the saved-size meter): the same tenant and session as the attachment upload. A GET with no body, so no CSRF token is needed.
   */
  async function storageRequest(method, name, body, { signal } = {}) {
    const { scope } = await app.loadScope();
    signal?.throwIfAborted();
    const response = await sendHttp(storagePath('/session', scope.tenantId, name), {
      method, credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal,
    });
    const json = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = json.error ?? json;
      throw Object.assign(new Error(error.message ?? 'Plus request failed'), { code: error.code, status: response.status, quota: error.quota });
    }
    return json;
  }
  const storage = createPlusStorageOperations({ app: { storageRequest } });

  async function attachmentRequest(pageId, body, options) {
    const { scope } = await app.loadScope();
    return sharingRequest('POST', '/tenants/' + encodeURIComponent(scope.tenantId)
      + '/workspaces/' + encodeURIComponent(scope.workspaceId) + '/pages/' + encodeURIComponent(pageId)
      + '/sharing/attachments', body, options);
  }

  /**
   * The comment author the screen shows as "me": the name the person chose (account.displayName), else Plus's own `authorName` on the row,
   * else (an older Plus sends neither; the comment rows carry the uid) the part of the account's email before the @, never the whole
   * address (personName in web/plus-profile.mjs). loadAccount() hands back the session
   * object each time, so a name saved in the settings (ctx.profileChanged writes it there) is picked up by the next read without asking
   * /session again.
   */
  async function identity() {
    const { account, uid } = await loadAccount();
    if (!uid || !account.email) return undefined;
    const displayName = validDisplayName(account.displayName);
    return { uid, email: account.email, ...(displayName && { displayName }) };
  }

  const writes = writable ? createPlusWorkspaceOperations({
    app: {
      deletedLinks: typeof window === 'undefined' ? new Map() : {
        get(key) {
          try { return JSON.parse(personStorage().getItem('pleiad-deleted-link:' + key) ?? 'null'); }
          catch { return null; }
        },
        set: (key, link) => personStorage().setItem('pleiad-deleted-link:' + key, JSON.stringify(link)),
        delete(key) {
          try { personStorage().removeItem('pleiad-deleted-link:' + key); } catch { /* storage unavailable */ }
        },
      },
      loadScope: () => app.loadScope(),
      workspaceRequest: (operation, input, options) => app.workspaceRequest(operation, input, options),
      syncRequest: (operation, body, options) => app.syncRequest(operation, body, options),
      attachmentRequest, sharingRequest,
    },
    read: (operation, input, options) => requestWorkspace(operation, input, options),
    identity,
  }) : {};
  /** Operations whose assembly and error names the desktop relay shares. */
  const shared = new Set([...writeOperations, 'listPages', 'listComments', 'listDatabases']);

  /**
   * @param {string} operation
   * @param {Record<string, unknown>} input
   * @param {{ signal?: AbortSignal }} options
   */
  async function requestWorkspace(operation, input, options = {}) {
    const send = (name, data) => app.workspaceRequest(name, data, options);
    if (operation === 'workspaces') {
      const { account, tenant, uid } = await loadAccount();
      return workspaceList({ uid, email: account.email, displayName: validDisplayName(account.displayName), tenants: account.tenants, current: tenant.id });
    }
    if (operation === 'selectWorkspace') {
      // The scope of this page is fixed when it loads (transport.mjs), so another workspace means loading the page again
      // with ?workspace= pointing at it: the same value the address already accepts (and that preferredTenant falls back from).
      const { account, uid } = await loadAccount();
      const id = String(input.id ?? '');
      if (!account.tenants.some(item => item.id === id)) throw Object.assign(new Error('Unknown workspace'), { code: 'NOT_FOUND' });
      if (!location) throw Object.assign(new Error('No address to change'), { code: 'FORBIDDEN' });
      const url = new URL(location.href);
      url.searchParams.set('workspace', id);
      for (const name of ['tenant', 'page', 'view']) url.searchParams.delete(name);
      url.hash = '#pleiad/pages';
      // Stay in this browser tab when switching, even though the new address looks like an external link.
      rememberBrowserChoice(url.href);
      location.assign(url.href);
      return { key: workspaceKey(uid, id), current: id, reload: true };
    }
    if (operation === 'createWorkspace') {
      // Plus makes it (POST /session/workspaces answers the account's workspaces) and the page loads again there, as for a switch.
      // The name rules and whether the account may make one are Plus's; its refusal comes back with Plus's code.
      const name = typeof input.name === 'string' ? input.name.trim() : '';
      if (!name) throw Object.assign(new Error('Invalid workspace name'), { code: 'INVALID' });
      const { account } = await loadAccount();
      const known = new Set(account.tenants.map(item => item.id));
      const post = async (path, body) => {
        const response = await sendHttp(path, {
          method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal: options.signal,
          headers: { 'X-CSRF-Token': account.csrf, ...(body && { 'Content-Type': 'application/json' }) }, ...(body && { body: JSON.stringify(body) }),
        });
        const json = await response.json().catch(() => ({}));
        if (response.ok) return json;
        const error = json.error ?? json;
        throw failureOf(Object.assign(new Error(error.message ?? 'Plus request failed'), { code: error.code, status: response.status }));
      };
      const json = await post('/session/workspaces', { name });
      const made = (Array.isArray(json.tenants) ? json.tenants : []).find(item => item?.id && !known.has(item.id));
      if (!made) throw Object.assign(new Error('Plus did not return the new workspace'), { code: 'UNAVAILABLE' });
      account.tenants = json.tenants;
      // An organization made before its first payment does not open until it is paid (403 not_plus). Ask before loading the page
      // there, so the refusal reaches the dialog that asked instead of a page that cannot load
      await post('/session/tenants/' + encodeURIComponent(made.id) + '/workspace');
      return requestWorkspace('selectWorkspace', { id: made.id }, options);
    }
    if (operation === 'attachmentUrl') {
      // The address Plus serves the attachment at (GET .../pages/{pageId}/attachments/{id}, the session cookie): PNG, JPEG and WebP inline.
      // An image shown from here is of the page's own origin; a blob: URL made from getAttachment is not allowed by the page's CSP (img-src 'self').
      const { scope } = await app.loadScope();
      return { url: '/session/tenants/' + encodeURIComponent(scope.tenantId) + '/workspaces/' + encodeURIComponent(scope.workspaceId)
        + '/pages/' + encodeURIComponent(String(input.pageId)) + '/attachments/' + encodeURIComponent(String(input.id)) };
    }
    if (operation === 'capabilities') {
      // The same answer as the desktop host: Plus's page format decides what is offered; a guest workspace only reads its structure.
      try { return capabilitiesFor((await loadAccount()).tenant); } catch { return pagesCapabilities; }
    }
    if (storageOperations.includes(operation)) {
      // Reading usage is open to a read-only reader too (the meter is not a write)
      try { return await storage[operation](input, options); } catch (error) { throw failureOf(error); }
    }
    if (unsupportedOperations.includes(operation)) {
      throw new WorkspaceRelayError('UNSUPPORTED', operation + ' is not available with Pleiad Plus pages yet');
    }
    // Personal owners can remove pages during the export window. Restore still requires Plus.
    if (personalCleanup && app.writable && operation === 'deletePage') return send(operation, input);
    if (!writable && writeOperations.includes(operation)) {
      // 読み取り専用の口は、書く操作を Plus へ出さない（transport が断らなくても、組み立てを通らない書き込みは出さない）
      throw new WorkspaceRelayError('FORBIDDEN', 'Plus workspace is read-only');
    }
    if (writable && shared.has(operation)) {
      try { return await writes[operation](input, options); } catch (error) { throw failureOf(error); }
    }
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
      columnsOf.set(database.id, database);
      const extras = { relatedTitles: { ...first.relatedTitles }, files: { ...first.files }, people: { ...first.people } };
      let offset = nextOffset;
      while (offset !== null && offset !== undefined) {
        const next = await send(operation, { ...input, offset });
        rows.push(...next.rows);
        Object.assign(extras.relatedTitles, next.relatedTitles);
        Object.assign(extras.files, next.files);
        Object.assign(extras.people, next.people);
        offset = next.nextOffset;
      }
      return projectDatabaseView(database, view, rows, extras);
    }
    const result = await send(operation, input);
    if (operation === 'getPage') return pageDocument(result, options);
    if (operation === 'getRow') {
      const { relatedTitles = {}, files = {}, people = {}, ...row } = result;
      const values = rowValues(row);
      return { ...values, relatedTitles: { ...peopleNames(columnsOf.get(row.databaseId), [values], people), ...relatedTitles }, files };
    }
    if (operation === 'getAttachment') return { ...result, bytes: result.content };
    return result;
  }

  // 共同編集: 開いたページの本文を手元の複製で持ち、collab の知らせで他の画面の変更を受け取る（core/plus/live-page.mjs）。
  // ページとデータベースの購読は、配信元を経由せず既存の接続券で共同編集サーバーに直接つなぐ。
  // 削除予定の組織（readOnly）は全部の書き込みを Plus が断るので、複製（collab 経由の書き込み口）も開かず、読む口だけにする
  const connect = () => new Socket('wss://collab.pleiad.dev/collab');
  const live = Socket && location?.href && !readOnly ? createLivePages({
    loadScope: () => app.loadScope(),
    request: (action, body) => app.syncRequest(action, body),
    subscribe: collabSubscriber({ request: (action, body) => app.syncRequest(action, body), connect }),
  }) : undefined;
  // データベースの変更の知らせ（行・列・ビュー）。読むだけの人も受け取る（開いている画面を読み直すだけ）
  const liveDatabases = Socket && location?.href && app.databaseTicket ? createLiveDatabases({
    loadScope: () => app.loadScope(),
    subscribe: databaseSubscriber({ ticket: databaseId => app.databaseTicket(databaseId), connect }),
  }) : undefined;

  // attachmentUrls: the screen of this reader is served by Plus under CSP img-src 'self', so an image is shown from a URL of that origin
  return { readOnly: !writable, attachmentUrls: true, requestWorkspace, ...(live ? { live } : {}), ...(liveDatabases ? { liveDatabases } : {}) };
}
