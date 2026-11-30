// デスクトップ版の「ページ」「データベース」を Pleiad Plus につなぐ中継（端末のホスト側）。
// 画面は今までどおり同じオリジンの POST /workspace-data/<op> を呼ぶだけで、Plus へは行かない。
// ホストが自分の Plus ログイン（core/plus/session.mjs の client）で Plus の /v1/workspace-data/<op> と
// /v1/workspace-page-sync/* を呼び、画面が読む形（core/workspace-data/store.mjs と同じ形）に直して返す。
// 読む操作はブラウザー版の読み手（web/ui/data/plus-workspace.mjs）をそのまま使う。
// 本文の編集（editBlocks）は、ブラウザー版と同じページ同期（Yjs の exchange）で書く。
// ローカルの SQLite のページはここを通らない（画面から見えない）。ファイルは消さず動かさない。
import { createHash } from 'node:crypto';
import { applyBlockEdit, blocksOf, createPageDocument, ensureBlockIds } from '../workspace-data/document.mjs';
import { pageSync } from '../workspace-data/sync.mjs';
import { isObject, requireValue, WorkspaceError } from '../workspace-data/validation.mjs';
import { createPlusWorkspaceReader } from '../../web/ui/data/plus-workspace.mjs';
import { PlusError } from './client.mjs';

const statusOf = new Map([['INVALID', 400], ['UNAUTHORIZED', 401], ['FORBIDDEN', 403], ['NOT_FOUND', 404], ['CONFLICT', 409],
  ['GENERATION', 409], ['SCOPE', 409], ['CAPACITY', 413], ['QUOTA_EXCEEDED', 413], ['UNSUPPORTED', 501], ['UNAVAILABLE', 503]]);
const statusCode = new Map([[400, 'INVALID'], [401, 'UNAUTHORIZED'], [403, 'FORBIDDEN'], [404, 'NOT_FOUND'], [409, 'CONFLICT'],
  [413, 'QUOTA_EXCEEDED'], [429, 'UNAVAILABLE']]);
// 画面が読み取る名前（pages-store.ts の errorFor）にそろえて返す Plus の誤りの名前
const passthrough = new Set(['CONFLICT', 'NOT_FOUND', 'FORBIDDEN', 'GENERATION', 'SCOPE', 'QUOTA_EXCEEDED', 'INVALID']);
const legacyId = /^legacy-(\d+)$/;

/** 画面へ返す誤り。status は HTTP の状態、quota は QUOTA_EXCEEDED の上限の情報 */
export class WorkspaceRelayError extends WorkspaceError {
  constructor(code, message, { quota } = {}) {
    super(code, message);
    this.status = statusOf.get(code) ?? 400;
    if (quota) this.quota = quota;
  }
}

/** Plus・ページ同期・書き換えの誤りを、画面が扱う {code, status, quota} にする */
export function relayErrorOf(error) {
  if (error instanceof WorkspaceRelayError || error instanceof WorkspaceError) return error;
  if (error instanceof PlusError) {
    if (error.code === 'network') return new WorkspaceRelayError('UNAVAILABLE', 'Pleiad Plus cannot be reached');
    if (error.code === 'unauthenticated') return new WorkspaceRelayError('UNAUTHORIZED', 'Sign in to Pleiad Plus');
    const named = error.body?.code;
    if (typeof named === 'string' && passthrough.has(named)) {
      return new WorkspaceRelayError(named, named, { quota: named === 'QUOTA_EXCEEDED' ? error.body.quota : undefined });
    }
    if (error.code === 'not_plus' || error.code === 'account_disabled') return new WorkspaceRelayError('FORBIDDEN', error.code);
    const code = error.status >= 500 || error.code === 'unavailable' ? 'UNAVAILABLE' : statusCode.get(error.status) ?? 'INVALID';
    return new WorkspaceRelayError(code, error.code ?? code);
  }
  return error;
}

const publicPage = ({ snapshot: _snapshot, databaseViews: _views, ...page }) => page;
/** requestId から決まる別の requestId（同じ元なら同じ値。再送を Plus に「同じ要求」と見せる） */
function derivedRequestId(requestId, label) {
  if (!requestId) return undefined;
  const hex = createHash('sha256').update(label + ':' + requestId).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
const unsupported = operation => () => { throw new WorkspaceRelayError('UNSUPPORTED', operation + ' is not available with Pleiad Plus pages yet'); };

/**
 * @param {object} o
 * @param {{ status: Function, client: { request: Function } }} o.session core/plus/session.mjs の createPlusSession の結果
 */
export function createPlusWorkspacePages({ session }) {
  let scoped; // { uid, promise }: ログインした人ごとの、個人のワークスペースの範囲

  async function signedInUid() {
    const { signedIn, uid } = await session.status({ refresh: false });
    if (!signedIn || !uid) throw new WorkspaceRelayError('UNAUTHORIZED', 'Sign in to Pleiad Plus');
    return uid;
  }

  async function loadScope() {
    const uid = await signedInUid();
    if (scoped?.uid !== uid) {
      const entry = { uid, promise: (async () => {
        const { tenants = [] } = await session.client.request('GET', '/v1/tenants');
        const tenant = tenants.find(item => item.kind === 'personal') ?? tenants[0];
        if (!tenant?.id) throw new WorkspaceRelayError('FORBIDDEN', 'Plus workspace unavailable');
        const { workspace_id: workspaceId } = await session.client.request('POST', `/v1/tenants/${encodeURIComponent(tenant.id)}/workspace`);
        if (!workspaceId) throw new WorkspaceRelayError('NOT_FOUND', 'Plus workspace unavailable');
        return { tenantId: tenant.id, workspaceId };
      })() };
      entry.promise.catch(() => { if (scoped === entry) scoped = undefined; });
      scoped = entry;
    }
    return scoped.promise;
  }

  const post = (path, body, signal) => session.client.request('POST', path, { body, signal });
  // ブラウザー版の読み手が呼ぶ口（web/transport.mjs の createPlusBrowserTransport と同じ名前・同じ形）
  const app = {
    loadScope: async () => ({ scope: await loadScope() }),
    async workspaceRequest(operation, input, { signal } = {}) {
      const scope = await loadScope();
      return post('/v1/workspace-data/' + operation, { ...input, version: 1, scope }, signal);
    },
    async syncRequest(operation, body, { signal } = {}) {
      await signedInUid();
      return post('/v1/workspace-page-sync/' + operation, body, signal);
    },
  };
  const reader = createPlusWorkspaceReader(app);
  const send = (operation, input) => app.workspaceRequest(operation, input);
  const read = (operation, input) => reader.requestWorkspace(operation, input);
  const pageOf = async id => publicPage(await send('getPage', { id }));

  async function removeQuietly(id) {
    try { const page = await send('getPage', { id }); await send('deletePage', { id, ifRevision: page.revision }); } catch { /* 片付けられなくても元の誤りを返す */ }
  }
  /** Plus は画面が決めた id を使う。使わない古い Plus なら、作ったものを片付けて「まだ使えない」と返す */
  async function sameId(created, id) {
    if (!id || created.id === id) return created;
    await removeQuietly(created.id);
    throw new WorkspaceRelayError('UNAVAILABLE', 'Pleiad Plus does not accept page ids yet');
  }

  // 同じ requestId の作り直し（つながらなかったときの再送）は、同じ入力でないと Plus が「別の入力」と断る。
  // 末尾の位置は最初に決めた値を覚えて、再送でも変えない。
  const positions = new Map();
  async function positionFor(parentId, requestId) {
    if (requestId && positions.has(requestId)) return positions.get(requestId);
    const tree = await send('listPages', {});
    const siblings = tree.filter(page => (page.parentId ?? null) === parentId);
    const position = siblings.length ? Math.max(...siblings.map(page => page.position)) + 1 : 0;
    if (requestId) {
      positions.set(requestId, position);
      if (positions.size > 200) positions.delete(positions.keys().next().value);
    }
    return position;
  }

  async function createPage({ id, parentId = null, title = '', requestId }) {
    const position = await positionFor(parentId, requestId);
    const created = await send('createPage', { id, parentId, title, position, requestId });
    return publicPage(await sameId(created, id));
  }

  async function updatePage({ id, title, parentId, position, ifRevision }) {
    let revision = ifRevision;
    const current = async () => revision ?? (await pageOf(id)).revision;
    if (title !== undefined) {
      await send('renamePage', { id, title, ifRevision: await current() });
      revision = undefined;
    }
    if (parentId !== undefined || position !== undefined) {
      const page = await pageOf(id);
      await send('movePage', { id, parentId: parentId === undefined ? page.parentId : parentId, position: position ?? page.position,
        ifRevision: revision ?? page.revision });
    }
    return pageOf(id);
  }

  async function createDatabase({ id, parentId = null, title = '', inline = false, views, requestId }) {
    const created = await send('createDatabase', { id, parentId, title, inline: Boolean(inline),
      initialView: views?.[0]?.kind === 'board' ? 'board' : 'table', requestId });
    await sameId(created, id);
    return { page: { ...await pageOf(created.id), inline: Boolean(inline) } };
  }

  async function editBlocks({ id, ifRevision, edits }) {
    requireValue(Array.isArray(edits), 'Block edits must be a list');
    const meta = await send('getPage', { id });
    if (ifRevision !== undefined && meta.revision !== ifRevision) throw new WorkspaceRelayError('CONFLICT', 'Page changed');
    const { scope } = await app.loadScope();
    const doc = createPageDocument();
    const sync = pageSync({ doc, scope: { ...scope, pageId: id, generation: meta.generation }, transport: {
      authorize: body => app.syncRequest('authorize', body),
      exchange: body => app.syncRequest('exchange', body),
    } });
    try {
      await sync.sync();
      if ([...doc.share.keys()].some(name => name !== 'default')) throw new WorkspaceRelayError('FORBIDDEN', 'Unsupported page document');
      const results = [];
      // blockId の無いブロックは、読み手が「legacy-<番号>」と呼んでいる。書くときに本物の id を付けて、同じ番号のブロックへ寄せる
      if (edits.some(edit => legacyId.test(edit?.blockId ?? ''))) doc.transact(() => ensureBlockIds(doc));
      const blocks = blocksOf(doc, { includeEmptyText: true });
      const resolve = edit => {
        const index = legacyId.exec(edit.blockId ?? '')?.[1];
        return index === undefined ? edit : { ...edit, blockId: blocks[Number(index)]?.attrs?.blockId ?? edit.blockId };
      };
      doc.transact(() => {
        for (const edit of edits) {
          requireValue(isObject(edit), 'Invalid block edit');
          results.push(applyBlockEdit(doc, resolve(edit)) ?? null);
        }
      });
      await sync.sync();
      return { page: await pageOf(id), results };
    } finally {
      sync.close({ discard: true });
      doc.destroy();
    }
  }

  // Plus の createRow は末尾にしか足せない。「この行の前に」と言われたら、足したあとで updateRow の beforeId で動かす
  // （動かせなくても行は足してある。並びだけ末尾のまま）。動かす要求は元の requestId から決めて、再送でも二重にならない。
  async function createRow({ databaseId, title = '', cells, beforeRowId, requestId }) {
    const created = await send('createRow', { databaseId, title, cells, requestId });
    let version = created.version;
    if (beforeRowId) {
      try {
        const moved = await send('updateRow', { id: created.id, databaseId, beforeId: beforeRowId, ifVersion: created.version,
          requestId: derivedRequestId(requestId, 'move-row') });
        version = moved.version ?? version;
      } catch { /* 並びは末尾のまま */ }
    }
    return { ...created, version, databaseId, title };
  }

  async function updateRow({ id, databaseId, title, cells, beforeRowId, ifVersion, requestId }) {
    const target = databaseId ?? (await send('getRow', { id })).databaseId;
    await send('updateRow', { id, databaseId: target, title, cells, ifVersion, requestId,
      ...(beforeRowId === undefined ? {} : { beforeId: beforeRowId }) });
    return read('getRow', { id, databaseId: target });
  }

  async function addComment(input) {
    if (input.range) throw new WorkspaceRelayError('UNSUPPORTED', 'Comments on selected text are not available with Pleiad Plus pages yet');
    return send('addComment', input);
  }

  const operations = {
    // 読む（ブラウザー版と同じ読み手）
    listPages: input => read('listPages', input), getPage: input => read('getPage', input), listComments: input => read('listComments', input),
    getAttachment: input => read('getAttachment', input), search: input => read('search', input),
    getDatabase: input => read('getDatabase', input), getView: input => read('getView', input),
    resolveView: input => read('resolveView', input), getRow: input => read('getRow', input),
    // 書く
    createPage, updatePage, editBlocks, createDatabase, createRow, updateRow, addComment,
    deletePage: ({ id, ifRevision }) => send('deletePage', { id, ifRevision }),
    restorePage: ({ deletionId }) => send('restorePage', { deletionId }),
    resolveComment: input => send('resolveComment', input),
  };
  for (const name of ['exchange', 'saveDatabase', 'parseFormula', 'listDatabases', 'backlinks', 'addAttachment',
    'exportWorkspace', 'previewWorkspace', 'importWorkspace', 'exportMarkdown', 'importMarkdown', 'previewCsv', 'importCsv', 'exportCsv']) {
    operations[name] = unsupported(name);
  }

  return {
    /** 画面の POST /workspace-data/<operation> の本体。誤りは {code, status, quota} の形にして投げる */
    async run(operation, input) {
      try { return await operations[operation](input); }
      catch (error) { throw relayErrorOf(error); }
    },
  };
}
