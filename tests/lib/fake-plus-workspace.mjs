// 偽の Plus にページ・データベースの口（/v1/tenants・/v1/workspace-data/<op>・/v1/workspace-page-sync/*）を足す。
// Plus が配るブラウザー版の口（GET /session・/session/workspace-data/<op>・/session/workspace-page-sync/*・添付・起動の manifest）も同じ中身で足す。
// こちらはログイン（Bearer）ではなく、クッキー + X-CSRF-Token の両方が合うときだけ通す（state.session）。
// 本物の Plus の代わりに、この端末のローカルのストア（core/workspace-data）を中身に使い、Plus の応答の形に直して返す。
// デスクトップ版の中継（core/plus/workspace-pages.mjs）と、ページの画面の試験が使う。
// 中継が Plus へ出した呼び出しは state.operations に残る（{ operation, body, authorization }）。
// ワークスペースは、はじめは個人の 1 つだけ。addWorkspace で組織・ゲストの所を足せる（それぞれ別のストア・段階・役割を持つ）。
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as Y from 'yjs';
import { createPageDocument, resolveRange } from '../../core/workspace-data/document.mjs';
import { openWorkspaceData } from '../../core/workspace-data/index.mjs';
import { fromBase64, toBase64, WorkspaceError } from '../../core/workspace-data/validation.mjs';

const readBody = async req => { const chunks = []; for await (const chunk of req) chunks.push(chunk); return Buffer.concat(chunks).toString('utf8'); };
const send = (res, status, body, headers = {}) => {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
};
const statusOf = { INVALID: 400, NOT_FOUND: 404, CONFLICT: 409, GENERATION: 409, FORBIDDEN: 403, QUOTA_EXCEEDED: 413 };
// Plus の getView / resolveView は、読み手（web/ui/data/plus-workspace.mjs）が組み立てる前の「生の行」（cells つき）と nextOffset を返す
const rawView = (data, offset) => ({
  view: data.view, databaseId: data.database.id, nextOffset: data.nextOffset,
  rows: data.rows.map(({ values, date, ...row }) => ({ ...row, databaseId: data.database.id,
    cells: Object.fromEntries(Object.entries(values).map(([id, cell]) => [id, cell.value])) })),
  offset,
});
const meta = page => ({ id: page.id, parentId: page.parentId, position: page.position, title: page.title,
  kind: page.kind, generation: page.generation, revision: page.revision, access: 'edit' });
// 本物の Plus の collab のページ形式（services/collab/page-format.mjs）が本文に持てるブロック。
// これ以外（image・file・mermaid・markdownTable・databaseView・childPage）を書くと 400（unsupported_block）になる
const plusPageBlocks = new Set(['paragraph', 'heading', 'codeBlock', 'checklistItem', 'toggleTitle', 'blockquote', 'bulletList', 'orderedList',
  'listItem', 'pageToggle', 'pageCallout', 'horizontalRule', 'hardBreak']);
function requirePlusPageFormat(store, scope, update) {
  const doc = createPageDocument(fromBase64(store.exchange({ id: scope.pageId, generation: scope.generation }).update));
  Y.applyUpdate(doc, fromBase64(update));
  const visit = node => {
    if (!(node instanceof Y.XmlElement)) return;
    if (!plusPageBlocks.has(node.nodeName)) throw new WorkspaceError('INVALID', 'unsupported_block');
    node.toArray().forEach(visit);
  };
  doc.getXmlFragment('default').toArray().forEach(visit);
}

/**
 * @param {{ route: Function }} plus startFakePlus の結果
 * @param {object} [o]
 * @param {string} [o.dir] 中身のストアの置き場（既定は一時のフォルダー）
 * @param {boolean} [o.honorIds] 画面が決めた id を使うか（既定 true。使わない古い Plus を真似るなら false）
 * @param {string} [o.tenantId] 個人のワークスペースの tenant id（既定は乱数。本物の Plus の API が /session で返す所属に合わせるときに渡す）
 */
export function installFakePlusWorkspace(plus, { dir, honorIds = true, tenantId = crypto.randomUUID() } = {}) {
  const dataDir = dir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'fake-plus-workspace-'));
  fs.mkdirSync(dataDir, { recursive: true });
  const workspaceId = crypto.randomUUID();
  // ワークスペースの一覧（入れた順に GET /v1/tenants が返す）。個人は state.stage をそのまま使う（今までの試験が触る口）
  const primary = { tenantId, workspaceId, dataDir, name: 'Personal', kind: 'personal', role: 'owner',
    get stage() { return state.stage; } };
  const workspaces = new Map([[tenantId, primary]]);
  const extraDirs = [];
  const state = {
    dataDir, tenantId, workspaceId,
    workspaces,
    operations: [],      // 中継からの /v1/workspace-data/<op> と page-sync の呼び出し
    failNext: null,      // { status, body, headers } を入れると、次の呼び出し 1 回がその誤りになる
    failOn: null,        // { operation, status, body } を入れると、その操作の次の 1 回だけがその誤りになる（ほかの操作は通る）
    stage: 'write',      // 'read' なら書く呼び出しは FORBIDDEN
    honorIds,            // false なら、画面が決めた id を使わない古い Plus を真似る
    comments: [],        // Plus のコメントの行（投稿者は uid、範囲は文書の相対位置）。ローカルのストアは使わない
    commentRequests: new Map(), // requestId → 返した行（同じ requestId の再送は同じ行を返す）
    commentAuthor: 'user-1', // 投稿者の uid（plus-host の偽のアカウントの uid）
    attachmentLimit: null, // 数を入れると、その byte 数を超える添付は 413 QUOTA_EXCEEDED（kind: file-size）
    newerDocs: new Map(), // pageId → Y.Doc: 先に新しい種類のブロックを持った Plus の本文（この版のストアは受けないので、同期だけがこの文書を読み書きする）
    // ブラウザー版のセッション。cookie は Cookie ヘッダーに入れる 1 組（name=value）、csrf は X-CSRF-Token。enabled を false にするとログイン切れ（401）
    session: { enabled: true, cookie: 'pleiad_session=fake-browser-session', csrf: crypto.randomBytes(16).toString('hex'), uid: 'user-1',
      email: 'person@example.test', pagesEnabled: true, preferredTenant: null, release: crypto.randomBytes(32).toString('hex') },
  };
  const open = (workspace = primary) => openWorkspaceData(workspace.dataDir);
  const withStore = (fn, workspace = primary) => { const store = open(workspace); try { return fn(store); } finally { store.close(); } };
  /** 組織・ゲストのワークスペースを足す。role: owner|admin|member|guest（guest はページ・データベースを作る・消す・動かすと 403） */
  function addWorkspace({ name, kind = 'organization', role = 'owner', stage = 'write', dir } = {}) {
    const workspace = { tenantId: crypto.randomUUID(), workspaceId: crypto.randomUUID(), name, kind, role, stage,
      dataDir: dir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'fake-plus-workspace-extra-')) };
    fs.mkdirSync(workspace.dataDir, { recursive: true });
    if (!dir) extraDirs.push(workspace.dataDir);
    workspaces.set(workspace.tenantId, workspace);
    return workspace;
  }
  /** 所属が外れた（組織から抜けた・ゲストの共有が解かれた）ことにする。中身は残す */
  const removeWorkspace = id => workspaces.delete(id);
  const structural = new Set(['createPage', 'createDatabase', 'deletePage', 'movePage', 'restorePage']);
  const bearer = req => /^Bearer .+/.test(req.headers.authorization ?? '');
  // /session/… はブラウザー版（クッキー + CSRF）、/v1/… はデスクトップのホスト（Bearer）。取り違えは通さない
  const viaSession = req => (req.url ?? '').startsWith('/session');
  const hasCookie = req => state.session.enabled && (req.headers.cookie ?? '').split(/;\s*/).includes(state.session.cookie);
  const authorized = req => viaSession(req) ? hasCookie(req) && req.headers['x-csrf-token'] === state.session.csrf : bearer(req);
  const via = req => viaSession(req) ? { session: true } : {};
  const reject = (res, status, code, extra = {}, headers = {}) => send(res, status, { version: 1, code, ...extra }, headers);
  const writes = new Set(['createPage', 'renamePage', 'movePage', 'deletePage', 'restorePage', 'createDatabase', 'createRow',
    'updateRow', 'addComment', 'resolveComment', 'addProperty', 'changeProperty', 'saveView']);
  // Plus の定義の操作は、1 回ごとに ifRevision（今の revision と同じ整数）を要る。違えば 409
  const atRevision = (store, body) => {
    const current = store.getDatabase({ id: body.databaseId });
    if (!Number.isSafeInteger(body.ifRevision) || current.revision !== body.ifRevision) throw new WorkspaceError('CONFLICT', 'database_revision');
    return current;
  };
  const choices = labels => labels.map(label => ({ id: crypto.randomUUID(), label }));
  const creatable = ['text', 'number', 'boolean', 'select', 'multi_select', 'date'];
  // 本物の Plus は、選択肢 1 つごとに revision を 1 進める（行ごとの引き金）。足す・変えるの後に、選択肢の数だけ余分に進める
  const bump = (store, id, times) => {
    for (let count = 0; count < times; count += 1) {
      const next = store.getDatabase({ id });
      store.saveDatabase({ id, properties: next.properties, views: next.views, ifRevision: next.revision });
    }
  };

  const operations = {
    listPages: store => store.listPages({ all: true, showInternal: true }).map(meta),
    getPage: (store, body) => {
      const page = store.getPage({ id: body.id });
      return { ...meta(page), snapshot: page.snapshot, databaseViews: [] };
    },
    createPage: (store, body) => meta(store.createPage({ ...(state.honorIds && body.id && { id: body.id }), parentId: body.parentId,
      title: body.title, position: body.position, requestId: body.requestId })),
    renamePage: (store, body) => { store.updatePage({ id: body.id, title: body.title, ifRevision: body.ifRevision }); return {}; },
    movePage: (store, body) => {
      store.updatePage({ id: body.id, parentId: body.parentId, position: body.position, ifRevision: body.ifRevision });
      return {};
    },
    deletePage: (store, body) => store.deletePage({ id: body.id, ifRevision: body.ifRevision }),
    restorePage: (store, body) => store.restorePage({ deletionId: body.deletionId }),
    createDatabase: (store, body) => {
      const result = store.createDatabase({ ...(state.honorIds && body.id && { id: body.id }), parentId: body.parentId, title: body.title,
        inline: body.inline, requestId: body.requestId, blockId: crypto.randomUUID(),
        views: [{ id: crypto.randomUUID(), name: 'Table', kind: body.initialView }] });
      return { id: result.page.id, title: result.page.title, properties: result.database.properties,
        views: result.database.views, revision: result.database.revision };
    },
    createRow: (store, body) => {
      const row = store.createRow({ databaseId: body.databaseId, title: body.title, cells: body.cells, requestId: body.requestId });
      return { id: row.id, version: row.version };
    },
    getRow: (store, body) => store.getRow({ id: body.id }),
    addProperty: (store, body) => {
      const current = atRevision(store, body);
      if (!creatable.includes(body.kind)) throw new WorkspaceError('INVALID', 'kind');
      const options = ['select', 'multi_select'].includes(body.kind) ? choices(body.options ?? []) : [];
      if (!['select', 'multi_select'].includes(body.kind) && body.options?.length) throw new WorkspaceError('INVALID', 'options');
      const property = { id: crypto.randomUUID(), name: body.name, kind: body.kind, ...(options.length || body.kind.endsWith('select') ? { options } : {}) };
      store.saveDatabase({ id: body.databaseId, properties: [...current.properties, property], views: current.views, ifRevision: current.revision });
      bump(store, body.databaseId, options.length);
      return { id: property.id, name: property.name, kind: property.kind, options };
    },
    changeProperty: (store, body) => {
      const current = atRevision(store, body);
      const old = current.properties.find(property => property.id === body.propertyId);
      if (!old) throw new WorkspaceError('NOT_FOUND', 'property');
      if (old.kind === body.kind || !creatable.includes(body.kind)) throw new WorkspaceError('INVALID', 'kind');
      const options = ['select', 'multi_select'].includes(body.kind) ? choices(body.options ?? []) : [];
      const next = { id: old.id, name: old.name, kind: body.kind, ...(body.kind.endsWith('select') ? { options } : {}) };
      store.saveDatabase({ id: body.databaseId, properties: current.properties.map(property => property.id === old.id ? next : property),
        views: current.views, ifRevision: current.revision });
      bump(store, body.databaseId, options.length);
      return { id: next.id, name: next.name, kind: next.kind, options };
    },
    saveView: (store, body) => {
      const current = atRevision(store, body);
      const id = body.viewId ?? crypto.randomUUID();
      if (body.viewId && !current.views.some(view => view.id === body.viewId)) throw new WorkspaceError('NOT_FOUND', 'view');
      const view = { id, name: body.name, kind: body.kind, settings: body.settings };
      store.saveDatabase({ id: body.databaseId, properties: current.properties,
        views: body.viewId ? current.views.map(old => old.id === id ? view : old) : [...current.views, view], ifRevision: current.revision });
      return { id, name: view.name, kind: view.kind, settings: body.settings };
    },
    updateRow: (store, body) => {
      const row = store.updateRow({ id: body.id, title: body.title, cells: body.cells, ifVersion: body.ifVersion, requestId: body.requestId,
        ...(body.beforeId === undefined ? {} : { beforeRowId: body.beforeId }) });
      return { id: row.id, version: row.version };
    },
    // Plus のコメント。範囲は文書の相対位置 {start:{blockId, relative}, end} で受け、ページの今の本文で検査する
    addComment: (store, body) => {
      const prior = state.commentRequests.get(body.requestId);
      if (prior) return prior;
      if (typeof body.body !== 'string' || !body.body.trim()) throw new WorkspaceError('INVALID', 'body');
      const page = store.getPage({ id: body.pageId });
      const parentId = body.threadId ?? null;
      let blockId = body.blockId ?? null;
      if (parentId) {
        const parent = state.comments.find(comment => comment.id === parentId && !comment.parentId);
        if (!parent) throw new WorkspaceError('NOT_FOUND', 'thread');
        if (body.range || body.blockId) throw new WorkspaceError('INVALID', 'threadId');
        blockId = parent.blockId;
      } else if (body.range) {
        const doc = createPageDocument(fromBase64(store.exchange({ id: body.pageId, generation: page.generation }).update));
        try {
          if (!resolveRange(doc, body.range) || (blockId && blockId !== body.range.start.blockId)) throw new WorkspaceError('INVALID', 'range');
          blockId = body.range.start.blockId;
        } finally { doc.destroy(); }
      }
      const comment = { id: crypto.randomUUID(), pageId: body.pageId, threadId: parentId, parentId, blockId, author: state.commentAuthor,
        body: body.body, range: body.range ?? null, createdAt: new Date().toISOString(), resolvedAt: null };
      state.comments.push(comment);
      if (body.requestId) state.commentRequests.set(body.requestId, comment);
      return comment;
    },
    resolveComment: (store, body) => {
      const comment = state.comments.find(item => item.id === body.id && item.pageId === body.pageId);
      if (!comment) throw new WorkspaceError('NOT_FOUND', 'comment');
      comment.resolvedAt = body.resolved ? comment.resolvedAt ?? new Date().toISOString() : null;
      return comment;
    },
    listComments: (store, body) => {
      store.getPage({ id: body.pageId });
      return state.comments.filter(comment => comment.pageId === body.pageId).map(comment => ({ ...comment }));
    },
    getDatabase: (store, body) => store.getDatabase({ id: body.id }),
    getView: (store, body) => rawView(store.getView({ databaseId: body.databaseId, viewId: body.viewId, offset: body.offset ?? 0,
      limit: body.limit }), body.offset ?? 0),
    resolveView: (store, body) => {
      const data = store.resolveView({ pageId: body.pageId, blockId: body.blockId, viewId: body.viewId, offset: body.offset ?? 0,
        limit: body.limit });
      if (!data) throw new WorkspaceError('NOT_FOUND', 'view');
      return rawView(data, body.offset ?? 0);
    },
    // Plus の getAttachment はページの id（pageId）も要る
    getAttachment: (store, body) => {
      if (typeof body.pageId !== 'string') throw new WorkspaceError('INVALID', 'pageId');
      const { bytes, ...attachment } = store.getAttachment({ id: body.id });
      if (attachment.pageId !== body.pageId) throw new WorkspaceError('NOT_FOUND', 'attachment');
      return { id: attachment.id, name: attachment.name, mediaType: attachment.mediaType, size: attachment.size, content: bytes };
    },
  };

  async function handle(req, res, run, operation, okStatus = 200, locate = body => workspaces.get(body.scope?.tenantId) ?? primary) {
    const text = await readBody(req);
    const body = text ? JSON.parse(text) : {};
    if (!authorized(req)) return reject(res, 401, 'FORBIDDEN');
    if (state.failOn && state.failOn.operation === operation) {
      const { status, body: failure } = state.failOn;
      state.failOn = null;
      state.operations.push({ operation, body, authorization: req.headers.authorization, failed: true, ...via(req) });
      return send(res, status, failure);
    }
    if (state.failNext) {
      const { status, body: failure, headers } = state.failNext;
      state.failNext = null;
      return send(res, status, failure, headers);
    }
    try {
      const workspace = locate(body);
      return send(res, okStatus, withStore(store => run(store, body, workspace), workspace));
    }
    catch (error) {
      if (error instanceof WorkspaceError) {
        const code = error.code === 'CAPACITY' ? 'QUOTA_EXCEEDED' : error.code;
        const fileSize = error.message === 'file-size';
        return reject(res, statusOf[code] ?? 400, code, code === 'QUOTA_EXCEEDED'
          ? { quota: fileSize ? { kind: 'file-size', limit: state.attachmentLimit } : { kind: 'pages', limit: 1000 } } : {});
      }
      throw error;
    }
  }

  plus.route('GET', '/v1/tenants', (req, res) => bearer(req)
    ? send(res, 200, { tenants: [...workspaces.values()].map(item => ({ id: item.tenantId, kind: item.kind, name: item.name, plan: 'plus',
      role: item.role, generation: 1 })) })
    : send(res, 401, { error: { code: 'unauthenticated', message: 'sign in' } }));
  plus.route('POST', new RegExp('^/(?:v1|session)/tenants/[^/]+/workspace$'), (req, res, url) => {
    if (!authorized(req)) return send(res, 401, { error: { code: 'unauthenticated', message: 'sign in' } });
    const found = workspaces.get(decodeURIComponent(url.pathname.split('/')[3]));
    return found ? send(res, 200, { workspace_id: found.workspaceId }) : send(res, 404, { error: { code: 'not_found', message: 'tenant' } });
  });
  plus.route('POST', new RegExp('^/(?:v1|session)/workspace-data/[A-Za-z]+$'), async (req, res, url) => {
    const operation = url.pathname.split('/').at(-1);
    return handle(req, res, (store, body, workspace) => {
      state.operations.push({ operation, body, authorization: req.headers.authorization, ...via(req) });
      if (body.scope?.tenantId !== workspace.tenantId || body.scope?.workspaceId !== workspace.workspaceId) throw new WorkspaceError('NOT_FOUND', 'scope');
      if (writes.has(operation) && workspace.stage !== 'write') throw new WorkspaceError('FORBIDDEN', 'stage');
      if (structural.has(operation) && workspace.role === 'guest') throw new WorkspaceError('FORBIDDEN', 'role');
      if (!operations[operation]) throw new WorkspaceError('INVALID', 'operation');
      return operations[operation](store, body);
    }, operation);
  });
  // 共有の添付の口（Plus の page-sharing-routes の POST .../pages/{pageId}/sharing/attachments）。画面の添付はこれで上げる。
  // 種類は中身から決める（png・jpeg・webp 以外は octet-stream）。同じ requestId の再送は、前と同じ添付を返す
  plus.route('POST', new RegExp('^/(?:v1|session)/tenants/[^/]+/workspaces/[^/]+/pages/[^/]+/sharing/attachments$'), async (req, res, url) => {
    const [, , , tenant, , workspace, , pageId] = url.pathname.split('/');
    return handle(req, res, (store, body, found) => {
      state.operations.push({ operation: 'sharing.addAttachment', body, authorization: req.headers.authorization, pageId, tenant, workspace, ...via(req) });
      if (tenant !== found.tenantId || workspace !== found.workspaceId) throw new WorkspaceError('NOT_FOUND', 'scope');
      if (found.stage !== 'write') throw new WorkspaceError('FORBIDDEN', 'stage');
      if (body.version !== 1 || typeof body.requestId !== 'string' || typeof body.name !== 'string' || !body.name.trim()
        || body.name.length > 180 || /[\\/\p{Cc}\p{Cs}]/u.test(body.name) || typeof body.content !== 'string' || !body.content) {
        throw new WorkspaceError('INVALID', 'attachment');
      }
      const bytes = Buffer.from(body.content, 'base64');
      if (state.attachmentLimit && bytes.length > state.attachmentLimit) throw new WorkspaceError('CAPACITY', 'file-size');
      const type = bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) ? 'image/png'
        : bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex')) ? 'image/jpeg'
          : bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP' ? 'image/webp' : 'application/octet-stream';
      const saved = store.addAttachment({ requestId: body.requestId, pageId, name: body.name.trim(), mediaType: type, bytes: body.content });
      return { attachment_id: saved.id, name: saved.name };
    }, 'sharing.addAttachment', 201, () => workspaces.get(tenant) ?? primary);
  });
  plus.route('POST', new RegExp('^/(?:v1|session)/workspace-page-sync/(authorize|exchange)$'), async (req, res, url) => {
    const operation = 'sync.' + url.pathname.split('/').at(-1);
    return handle(req, res, (store, body, workspace) => {
      state.operations.push({ operation, body, authorization: req.headers.authorization, ...via(req) });
      const { scope } = body;
      const page = store.getPage({ id: scope.pageId });
      if (page.generation !== scope.generation) throw new WorkspaceError('GENERATION', 'generation');
      if (operation === 'sync.authorize') return { version: 1, scope, access: workspace.stage === 'write' ? 'edit' : 'read', ticket: 'fake-ticket' };
      const newer = state.newerDocs.get(scope.pageId);
      if (newer) {
        if (body.update !== undefined) Y.applyUpdate(newer, fromBase64(body.update));
        const update = body.vector === undefined ? Y.encodeStateAsUpdate(newer) : Y.encodeStateAsUpdate(newer, fromBase64(body.vector));
        return { version: 1, scope, ack: { requestId: body.requestId, durable: true }, update: toBase64(update) };
      }
      if (body.update !== undefined) requirePlusPageFormat(store, scope, body.update);
      const result = store.exchange({ id: scope.pageId, generation: scope.generation, vector: body.vector, update: body.update });
      return { version: 1, scope, ack: { requestId: body.requestId, durable: true }, update: result.update };
    }, operation);
  });
  // ブラウザー版が起動で読む 2 つ: 配布の manifest（api.browser）と GET /session（アカウント・csrf・所属・ページが使えるか）
  plus.route('GET', new RegExp('^/_app/releases/[a-f0-9]{64}/startup\\.json$'), (req, res, url) =>
    send(res, 200, { release: url.pathname.split('/')[3], api: { browser: 1 } }));
  plus.route('GET', '/session', (req, res) => {
    if (!hasCookie(req)) return send(res, 401, { error: { code: 'unauthenticated', message: 'sign in' } });
    const { uid, email, csrf, pagesEnabled, preferredTenant } = state.session;
    return send(res, 200, { accountId: uid, uid, email, csrf, pagesEnabled, appApi: { browser: 1 },
      tenants: [...workspaces.values()].map(item => ({ id: item.tenantId, kind: item.kind, name: item.name, role: item.role })),
      ...(preferredTenant && { preferredTenant }) });
  });

  return { state, open, withStore, addWorkspace, removeWorkspace,
    close() { for (const dir of [dataDir, ...extraDirs]) fs.rmSync(dir, { recursive: true, force: true }); } };
}
