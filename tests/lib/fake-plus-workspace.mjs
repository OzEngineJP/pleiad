// 偽の Plus にページ・データベースの口（/v1/tenants・/v1/workspace-data-v2/<op>・/v1/workspace-page-sync/*）を足す。
// Plus が配るブラウザー版の口（GET /session・/session/workspace-data-v2/<op>・/session/workspace-page-sync/*・添付・起動の manifest）も同じ中身で足す。
// こちらはログイン（Bearer）ではなく、クッキー + X-CSRF-Token の両方が合うときだけ通す（state.session）。
// 本物の Plus の代わりに、この端末のローカルのストア（core/workspace-data）を中身に使い、Plus の応答の形に直して返す。
// デスクトップ版の中継（core/plus/workspace-pages.mjs）と、ページの画面の試験が使う。
// 中継が Plus へ出した呼び出しは state.operations に残る（{ operation, body, authorization }）。
// ワークスペースは、はじめは個人の 1 つだけ。addWorkspace で組織・ゲストの所を足せる（それぞれ別のストア・段階・役割を持つ）。
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WebSocketServer } from 'ws';
import * as Y from 'yjs';
import { collabDocumentName, databaseDocumentName, encodeAwarenessFrame, encodeFrame, frameReader, readAwareness } from '../../core/plus/collab-feed.mjs';
import { isNotetakerAttrs } from '../../core/notetaker/record.mjs';
import { createPageDocument, resolveRange } from '../../core/workspace-data/document.mjs';
import { openWorkspaceData } from '../../core/workspace-data/index.mjs';
import { fromBase64, toBase64, WorkspaceError } from '../../core/workspace-data-core/validation.mjs';

const readBody = async req => { const chunks = []; for await (const chunk of req) chunks.push(chunk); return Buffer.concat(chunks).toString('utf8'); };
const send = (res, status, body, headers = {}) => {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
};
const statusOf = { INVALID: 400, NOT_FOUND: 404, CONFLICT: 409, GENERATION: 409, READ_ONLY: 409, FORBIDDEN: 403, QUOTA_EXCEEDED: 413 };
// Plus の getView / resolveView は、読み手（web/ui/data/plus-workspace.mjs）が組み立てる前の「生の行」（cells つき）と nextOffset を返す
const rawView = (data, offset) => ({
  view: data.view, databaseId: data.database.id, nextOffset: data.nextOffset,
  // 計算の列の失敗は、本物の Plus と同じく cells に入れず errors[propertyId] = {code, message} にする
  rows: data.rows.map(({ values, date, ...row }) => {
    const errors = Object.fromEntries(Object.entries(values).filter(([, cell]) => cell.error).map(([id, cell]) => [id, cell.error]));
    return { ...row, databaseId: data.database.id,
      cells: Object.fromEntries(Object.entries(values).filter(([, cell]) => !cell.error).map(([id, cell]) => [id, cell.value])),
      ...(Object.keys(errors).length && { errors }) };
  }),
  offset,
  // Plus は、読める関係の先の行の名前（relatedTitles）とファイルの列の添付（files）も返す
  relatedTitles: data.relatedTitles ?? {}, files: data.files ?? {}, people: peopleOf(data),
});
const peopleOf = data => {
  const personProperties = new Set((data.database?.properties ?? []).filter(property => property.kind === 'person').map(property => property.id));
  const ids = new Set((data.rows ?? []).flatMap(row => Object.entries(row.values ?? {})
    .filter(([id, cell]) => personProperties.has(id) && typeof cell.value === 'string').map(([, cell]) => cell.value)));
  return Object.fromEntries([...ids].map(id => [id, { id, displayName: peopleCatalog.find(person => person.id === id)?.displayName ?? id }]));
};
const peopleCatalog = [
  { id: 'user-1', displayName: 'Hanako Yamada' },
  { id: 'user-2', displayName: 'Taro Suzuki' },
  { id: 'user-3', displayName: 'Taro Suzuki' },
];
const meta = page => ({ id: page.id, parentId: page.parentId, position: page.position, title: page.title,
  kind: page.kind, generation: page.generation, revision: page.revision, access: 'edit' });
// 本物の Plus の collab のページ形式（services/collab/page-format.mjs。Plus 側の workspace-page-sync の文書の取り決め）が本文に持てるブロック。
// 画像・ファイル・Mermaid・Markdown の表・リンクしたビュー（databaseView）・子ページ・ノートテイカーを含む。それ以外は 400（unsupported_block）、
// 持たない属性は unsupported_attr、形の誤りは invalid_attr、新しく書いた参照が読めない所を指すと invalid_reference
// （本物はどれも 400 bad_request で、理由は線に出ない。この偽は理由を WorkspaceError の message に残す）
const plusTextBlocks = new Set(['paragraph', 'heading', 'codeBlock', 'checklistItem', 'toggleTitle', 'mermaid']);
const plusContainers = new Set(['blockquote', 'bulletList', 'orderedList', 'listItem', 'pageToggle', 'pageCallout']);
const plusLeaves = new Set(['horizontalRule', 'hardBreak', 'image', 'file', 'markdownTable', 'databaseView', 'childPage', 'notetaker']);
const plusLeafAttributes = {
  image: ['blockId', 'attachmentId', 'url', 'name', 'alt'], file: ['blockId', 'attachmentId', 'url', 'name', 'alt'],
  markdownTable: ['blockId', 'header', 'rows', 'align'], databaseView: ['blockId', 'databaseId', 'viewId', 'display'], childPage: ['blockId', 'pageId'],
  // ノートテイカー（記録は attrs の JSON。本物は形と大きさを確かめる。この偽は attrs の名前と、記録の形に合うかだけを見る）
  notetaker: ['blockId', 'title', 'language', 'format', 'formatNote', 'memo', 'startedAt', 'endedAt', 'durationMs', 'transcript', 'summary', 'split', 'origin', 'voices'],
};
const plusId = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);
const plusText = value => typeof value === 'string' && !value.includes('\0');
const invalidAttr = () => new WorkspaceError('INVALID', 'invalid_attr');
function plusLeafShape(name, node) {
  const attrs = Object.fromEntries(Object.entries(node.getAttributes()).filter(([, value]) => value !== null && value !== undefined));
  if (Object.keys(attrs).some(key => !plusLeafAttributes[name].includes(key))) throw new WorkspaceError('INVALID', 'unsupported_attr');
  if (name === 'image' || name === 'file') {
    const { attachmentId, url, name: label, alt } = attrs;
    if (attachmentId !== undefined && !plusId(attachmentId)) throw invalidAttr();
    if (url !== undefined && (typeof url !== 'string' || url.length > 2048 || !/^https?:\/\/\S+$/i.test(url))) throw invalidAttr();
    if (attachmentId === undefined && url === undefined) throw invalidAttr();
    if (label !== undefined && (!plusText(label) || label.length > 256)) throw invalidAttr();
    if (alt !== undefined && (!plusText(alt) || alt.length > 1024)) throw invalidAttr();
  } else if (name === 'markdownTable') {
    const { header, rows, align } = attrs;
    const row = cells => Array.isArray(cells) && cells.length === header?.length && cells.every(plusText);
    if (!Array.isArray(header) || !header.length || !header.every(plusText) || !Array.isArray(rows) || !rows.every(row)
      || !Array.isArray(align) || align.length !== header.length || !align.every(value => value === null || ['left', 'center', 'right'].includes(value))) throw invalidAttr();
  } else if (name === 'databaseView') {
    if (!plusId(attrs.databaseId) || !plusId(attrs.viewId) || (attrs.display !== undefined && !['inline', 'full', 'linked'].includes(attrs.display))) throw invalidAttr();
  } else if (name === 'notetaker') {
    const { blockId: _blockId, ...record } = attrs;
    if (!isNotetakerAttrs(record)) throw invalidAttr();
  } else if (!plusId(attrs.pageId)) throw invalidAttr();
  return attrs;
}
// 参照が指す所の確かめ（本物の Plus は同じワークスペースにあり、ごみ箱に無く、書く人が読めるものだけ。偽の store は消したページを持たない）
function plusReferenceKeys(name, attrs) {
  if (name === 'image' || name === 'file') return attrs.attachmentId ? [`attachment:${attrs.attachmentId}`] : [];
  if (name === 'databaseView') return [`database:${attrs.databaseId}:${attrs.viewId}`];
  if (name === 'childPage') return [`page:${attrs.pageId}`];
  return [];
}
function plusReferenceReadable(store, key) {
  const [kind, id, viewId] = key.split(':');
  try {
    if (kind === 'attachment') return Boolean(store.getAttachment({ id }));
    if (kind === 'page') return Boolean(store.getPage({ id }));
    return store.getDatabase({ id }).views.some(view => view.id === viewId);
  } catch { return false; }
}
function requirePlusPageFormat(store, scope, update) {
  const doc = createPageDocument(fromBase64(store.exchange({ id: scope.pageId, generation: scope.generation }).update));
  const known = new Set();
  const collect = node => {
    if (!(node instanceof Y.XmlElement)) return;
    if (plusLeafAttributes[node.nodeName]) for (const key of plusReferenceKeys(node.nodeName, node.getAttributes())) known.add(key);
    node.toArray().forEach(collect);
  };
  doc.getXmlFragment('default').toArray().forEach(collect);
  Y.applyUpdate(doc, fromBase64(update));
  const unsupported = () => new WorkspaceError('INVALID', 'unsupported_block');
  const visit = (node, parent) => {
    if (node instanceof Y.XmlText) {
      if (!plusTextBlocks.has(parent)) throw unsupported();
      // Mermaid の元の文章は印を持てない
      if (parent === 'mermaid' && node.toDelta().some(part => Object.keys(part.attributes ?? {}).length)) throw new WorkspaceError('INVALID', 'unsupported_mark');
      return;
    }
    if (!(node instanceof Y.XmlElement)) throw unsupported();
    const name = node.nodeName;
    if (!plusTextBlocks.has(name) && !plusContainers.has(name) && !plusLeaves.has(name)) throw unsupported();
    if (plusLeaves.has(name) && name !== 'horizontalRule' && name !== 'hardBreak' && node.length) throw unsupported();
    if (plusLeafAttributes[name]) {
      const attrs = plusLeafShape(name, node);
      for (const key of plusReferenceKeys(name, attrs)) {
        if (!known.has(key) && !plusReferenceReadable(store, key)) throw new WorkspaceError('INVALID', 'invalid_reference');
      }
    }
    node.toArray().forEach(child => visit(child, name));
  };
  doc.getXmlFragment('default').toArray().forEach(child => visit(child, undefined));
}
// 本物の Plus の sharedPage.references を真似る。本文のブロックが指す先のうち、書く人が読める分だけ名前・大きさを返す。
// 読めない・無い・ごみ箱は null（区別しない）。ゲストの database は読めない扱い。hidden は「在るが読めない」ことにする id の集まり
function plusSnapshotReferences(store, snapshot, workspace, hidden) {
  const references = { attachments: {}, pages: {}, databases: {} };
  const read = fn => { try { return fn() ?? null; } catch { return null; } };
  const visit = node => {
    if (!(node instanceof Y.XmlElement)) return;
    const { attachmentId, pageId, databaseId } = node.getAttributes();
    if ((node.nodeName === 'image' || node.nodeName === 'file') && attachmentId) {
      references.attachments[attachmentId] = hidden.has(attachmentId) ? null : read(() => {
        const { bytes, ...item } = store.getAttachment({ id: attachmentId });
        return { name: item.name, mediaType: item.mediaType, size: item.size ?? Buffer.from(bytes, 'base64').length };
      });
    } else if (node.nodeName === 'childPage' && pageId) {
      references.pages[pageId] = hidden.has(pageId) ? null : read(() => ({ title: store.getPage({ id: pageId }).title }));
    } else if (node.nodeName === 'databaseView' && databaseId) {
      references.databases[databaseId] = hidden.has(databaseId) || workspace?.role === 'guest' ? null : read(() => ({
        title: store.getPage({ id: databaseId }).title,
        views: Object.fromEntries(store.getDatabase({ id: databaseId }).views.map(view => [view.id, view.name])),
      }));
    }
    node.toArray().forEach(visit);
  };
  createPageDocument(fromBase64(snapshot)).getXmlFragment('default').toArray().forEach(visit);
  return references;
}

/**
 * @param {{ route: Function }} plus startFakePlus の結果
 * @param {object} [o]
 * @param {string} [o.dir] 中身のストアの置き場（既定は一時のフォルダー）
 * @param {boolean} [o.honorIds] 画面が決めた id を使うか（既定 true。使わない古い Plus を真似るなら false）
 * @param {string} [o.tenantId] 個人のワークスペースの tenant id（既定は乱数。本物の Plus の API が /session で返す所属に合わせるときに渡す）
 */
export function installFakePlusWorkspace(plus, { dir, honorIds = true, tenantId = crypto.randomUUID(), pageAccess, legacyWorkspaceData = false } = {}) {
  const dataDir = dir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'fake-plus-workspace-'));
  fs.mkdirSync(dataDir, { recursive: true });
  const workspaceId = crypto.randomUUID();
  // ワークスペースの一覧（入れた順に GET /v1/tenants が返す）。個人は state.stage をそのまま使う（今までの試験が触る口）
  const primary = { tenantId, workspaceId, dataDir, name: 'Personal', kind: 'personal', role: 'owner', own: true,
    get stage() { return state.stage; } };
  const workspaces = new Map([[tenantId, primary]]);
  const extraDirs = [];
  const state = {
    dataDir, tenantId, workspaceId,
    workspaces,
    workspaceDataPaths: [],
    operations: [],      // 中継からの /v1/workspace-data-v2/<op> と page-sync の呼び出し
    people: peopleCatalog, // listPeople が返す組織の候補（識別子と表示名だけ）
    failNext: null,      // { status, body, headers } を入れると、次の呼び出し 1 回がその誤りになる
    failOn: null,        // { operation, status, body } を入れると、その操作の次の 1 回だけがその誤りになる（ほかの操作は通る）
    createFail: null,    // { status, body } を入れると、ワークスペースを作る次の 1 回がその誤り（名前を受けない 400、支払いが無くて作れない 403 not_plus など）
    // true にすると、次に作る組織は支払い待ち（本物の Plus が組織の支払いを先に開けているときと同じく、作れるが開くと 403 not_plus）
    createUnpaid: false,
    stage: 'write',      // 'read' なら書く呼び出しは FORBIDDEN
    honorIds,            // false なら、画面が決めた id を使わない古い Plus を真似る
    comments: [],        // Plus のコメントの行（投稿者は uid、範囲は文書の相対位置）。ローカルのストアは使わない
    commentRequests: new Map(), // requestId → 返した行（同じ requestId の再送は同じ行を返す）
    commentAuthor: 'user-1', // 投稿者の uid（plus-host の偽のアカウントの uid）
    commentAuthorName: 'Hanako Yamada', // Plus が読むときに付ける投稿者の今の表示名（メールの @ より前ではない名前にして、取り違えを見分ける）
    attachmentLimit: null, // 数を入れると、その byte 数を超える添付は 413 QUOTA_EXCEEDED（kind: file-size）
    // ストレージ（保存容量）。GET .../storage/usage は usage を返す。usageFail に { status, body } を入れると、使用量の次の 1 回がその誤り
    // trashed は、どのブロックにも使われなくなってごみ箱に入れた添付の id → 大きさ（POST .../sharing/attachments/{id}/release で入り、POST .../storage/restore で出る）。
    // trashPurged に { files, bytes } を入れると、ごみ箱に入れる次の 1 回の答えに { trashPurged } が付く（ごみ箱の古いファイルが完全に消えた）
    // restoreFail に { status, body } を入れると、戻す口の次の 1 回がその誤り（容量が足りない 413 workspace_storage_limit など）
    storage: { usage: { usedBytes: 0, limitBytes: 1_000_000_000, filesBytes: 0, hostsBytes: null, hostsKnown: false, canAddCapacity: false },
      usageFail: null, trashed: new Map(), restoreFail: null, trashPurged: null },
    cloudHosts: [],    // 組織のホスト一覧（host-catalog）へ載せるクラウドのホストの行。tests/lib/cloud-host-screen.mjs が足す
    hiddenReferences: new Set(), // 在るが書く人が読めないことにする id（添付・ページ・データベース）。getPage の references では null になる
    newerDocs: new Map(),// pageId → Y.Doc: 先に新しい種類のブロックを持った Plus の本文（この版のストアは受けないので、同期だけがこの文書を読み書きする）
    // ブラウザー版のセッション。cookie は Cookie ヘッダーに入れる 1 組（name=value）、csrf は X-CSRF-Token。enabled を false にするとログイン切れ（401）
    session: { enabled: true, cookie: 'pleiad_session=fake-browser-session', csrf: crypto.randomBytes(16).toString('hex'), uid: 'user-1',
      email: 'person@example.test', pagesEnabled: true, preferredTenant: null, release: crypto.randomBytes(32).toString('hex') },
  };
  // Plus's own server does not touch the bodies of the parents when a page moves or is deleted (its operations do), so neither does this
  const open = (workspace = primary) => openWorkspaceData(workspace.dataDir, { linkChildPages: false });
  const withStore = (fn, workspace = primary) => { const store = open(workspace); try { return fn(store); } finally { store.close(); } };
  /**
   * 組織・ゲストのワークスペースを足す。role: owner|admin|member|guest（guest はページ・データベースを作る・消す・動かすと 403）。
   * deleteAt（ISO 文字列）を渡すと「削除予定」の組織: /session の所属に deleteAt が載り、書く呼び出しは 409 READ_ONLY（読むだけ）
   */
  function addWorkspace({ name, kind = 'organization', role = 'owner', stage = 'write', dir, deleteAt, unpaid } = {}) {
    const workspace = { tenantId: crypto.randomUUID(), workspaceId: crypto.randomUUID(), name, kind, role, stage, deleteAt, unpaid,
      dataDir: dir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'fake-plus-workspace-extra-')) };
    fs.mkdirSync(workspace.dataDir, { recursive: true });
    if (!dir) extraDirs.push(workspace.dataDir);
    workspaces.set(workspace.tenantId, workspace);
    return workspace;
  }
  /** 所属が外れた（組織から抜けた・ゲストの共有が解かれた）ことにする。中身は残す */
  const removeWorkspace = id => workspaces.delete(id);
  /** ブラウザー版のセッションが知る所属（GET /session と、作った後の POST /session/workspaces が返す形） */
  const sessionTenants = () => [...workspaces.values()].map(item => ({ id: item.tenantId, kind: item.kind, name: item.name, role: item.role, own: item.own === true,
    ...(item.deleteAt && { deleteAt: item.deleteAt }) }));
  const structural = new Set(['createPage', 'createDatabase', 'deletePage', 'movePage', 'restorePage', 'saveDefinition']);
  const bearer = req => /^Bearer .+/.test(req.headers.authorization ?? '');
  // /session/… はブラウザー版（クッキー + CSRF）、/v1/… はデスクトップのホスト（Bearer）。取り違えは通さない
  const viaSession = req => (req.url ?? '').startsWith('/session');
  const hasCookie = req => state.session.enabled && (req.headers.cookie ?? '').split(/;\s*/).includes(state.session.cookie);
  const authorized = req => viaSession(req) ? hasCookie(req) && req.headers['x-csrf-token'] === state.session.csrf : bearer(req);
  const via = req => viaSession(req) ? { session: true } : {};
  const reject = (res, status, code, extra = {}, headers = {}) => send(res, status, { version: 1, code, ...extra }, headers);
  const writes = new Set(['createPage', 'renamePage', 'movePage', 'deletePage', 'restorePage', 'purgeTrash', 'createDatabase', 'createRow',
    'updateRow', 'addComment', 'resolveComment', 'saveDefinition']);
  const operations = {
    // 書く人が読めないページ（hiddenReferences）は、本物の Plus と同じく一覧にも出ない
    listPages: store => store.listPages({ all: true, showInternal: true }).filter(page => !state.hiddenReferences.has(page.id)).map(meta),
    getPage: (store, body, workspace) => {
      const page = store.getPage({ id: body.id });
      return { ...meta(page), ...(pageAccess !== undefined && { access: pageAccess }), snapshot: page.snapshot, databaseViews: [],
        references: plusSnapshotReferences(store, page.snapshot, workspace, state.hiddenReferences) };
    },
    createPage: (store, body) => meta(store.createPage({ ...(state.honorIds && body.id && { id: body.id }), parentId: body.parentId,
      title: body.title, position: body.position, requestId: body.requestId })),
    renamePage: (store, body) => { store.updatePage({ id: body.id, title: body.title, ifRevision: body.ifRevision }); return {}; },
    movePage: (store, body) => {
      store.updatePage({ id: body.id, parentId: body.parentId, position: body.position, ifRevision: body.ifRevision });
      return {};
    },
    deletePage: (store, body, workspace) => {
      const result = store.deletePage({ id: body.id, ifRevision: body.ifRevision });
      // like Plus: the collab server rechecks open connections and closes them with NOT_FOUND once the page is hidden
      for (const pageId of result.pageIds) collab.closePage({ tenantId: workspace.tenantId, workspaceId: workspace.workspaceId, pageId }, 'NOT_FOUND');
      return result;
    },
    restorePage: (store, body) => store.restorePage({ deletionId: body.deletionId }),
    listTrash: store => store.listTrash(),
    purgeTrash: (store, body) => store.purgeTrash({ deletionId: body.deletionId }),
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
    // Plus は、行と一緒に関係の先の名前（relatedTitles）とファイルの列の添付（files）も返す
    getRow: (store, body) => {
      const { relatedTitles, files } = store.getRow({ id: body.id, includeValues: true });
      const row = store.getRow({ id: body.id });
      return { ...row, relatedTitles, files, people: peopleOf({ database: store.getDatabase({ id: row.databaseId }), rows: [store.getRow({ id: body.id, includeValues: true })] }) };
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
      const comment = { id: crypto.randomUUID(), pageId: body.pageId, threadId: parentId, parentId, blockId, author: state.commentAuthor, authorName: state.commentAuthorName,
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
    parseFormula: (store, body) => {
      return store.parseFormula({ databaseId: body.databaseId, source: body.source });
    },
    getDatabase: (store, body) => store.getDatabase({ id: body.id }),
    listPeople: (store, body, workspace) => {
      store.getDatabase({ id: body.databaseId });
      if (workspace.role === 'guest') throw new WorkspaceError('FORBIDDEN', 'guest');
      return { people: workspace.kind === 'personal'
        ? state.people.filter(({ id }) => id === state.session.uid) : state.people };
    },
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
      const result = withStore(store => run(store, body, workspace), workspace);
      return send(res, typeof okStatus === 'function' ? okStatus(result) : okStatus, result); // 関数なら、答えの中身で状態を決める
    }
    catch (error) {
      if (error instanceof WorkspaceError) {
        const code = error.code === 'CAPACITY' ? 'QUOTA_EXCEEDED' : error.code;
        // ページ同期（exchange）の形・参照の断りは、本物の Plus と同じく code が bad_request で、理由は message にだけ入る
        if (operation?.startsWith('sync.') && code === 'INVALID') return send(res, 400, { error: { code: 'bad_request', message: error.message } });
        const fileSize = error.message === 'file-size';
        // 数式の誤りは、本物の Plus と同じく理由を message に入れる（画面がそのまま出す）
        return reject(res, statusOf[code] ?? 400, code, code === 'QUOTA_EXCEEDED'
          ? { quota: fileSize ? { kind: 'file-size', limit: state.attachmentLimit } : { kind: 'pages', limit: 1000 } }
          : /^FORMULA_/.test(code) ? { message: error.message } : {});
      }
      throw error;
    }
  }

  // 契約が終わって読むだけの期間の個人（deleteAt は読める期限）は、頼まれた時だけ返す
  plus.route('GET', '/v1/tenants', (req, res, url) => bearer(req)
    ? send(res, 200, { tenants: [...workspaces.values()].filter(item => item.kind !== 'personal' || !item.deleteAt
      || url.searchParams.get('personalRead') === '1').map(item => ({ id: item.tenantId, kind: item.kind, name: item.name, plan: 'plus',
      role: item.role, own: item.own === true, generation: 1, ...(item.deleteAt && { deleteAt: item.deleteAt }) })) })
    : send(res, 401, { error: { code: 'unauthenticated', message: 'sign in' } }));
  // PC 版が読むワークスペース別の一覧。GET /v1/hosts と同じ登録から、ここにつないだ PC だけを返す。
  plus.route('GET', new RegExp('^/v1/tenants/[^/]+/host-catalog$'), (req, res, url) => {
    if (!bearer(req)) return send(res, 401, { error: { code: 'unauthenticated', message: 'sign in' } });
    const found = workspaces.get(decodeURIComponent(url.pathname.split('/')[3]));
    if (!found || found.role === 'guest') return send(res, 404, { error: { code: 'not_found', message: 'tenant' } });
    const hosts = [];
    for (const host of Object.values(plus.state.hosts)) {
      const link = host.workspaces?.find(w => w.tenantId === found.tenantId);
      if (!link || (host.uid !== state.session.uid && !link.shared)) continue;
      hosts.push({ id: host.hostId, name: host.name, kind: 'pc', status: host.online ? 'ready' : 'offline',
        publicKey: host.publicKey, workspaces: [{ tenantId: found.tenantId, shared: link.shared === true }] });
    }
    // 組織のクラウドのホスト（state.cloudHosts の行: { id, name, status, mine?, ownerName?, tenantId }）。tenantId が合う組織の一覧にだけ載る
    for (const row of state.cloudHosts) {
      if (row.tenantId !== found.tenantId) continue;
      const { tenantId, ...rest } = row;
      hosts.push({ kind: 'cloud', mine: true, ...rest, workspaces: [{ tenantId, shared: true }] });
    }
    return send(res, 200, { hosts, updatesRequired: [] });
  });
  // 組織の名簿（本物の Plus の GET /v1/tenants/{id}/directory）。ホストが bot の管理の関所（core/plus/org-roles.mjs）で読む。
  // 偽のアカウント（session.uid）だけが、足したときの role で並ぶ。本物と同じく、ゲスト・所属の無い組織は 404
  plus.route('GET', new RegExp('^/v1/tenants/[^/]+/directory$'), (req, res, url) => {
    if (!bearer(req)) return send(res, 401, { error: { code: 'unauthenticated', message: 'sign in' } });
    const found = workspaces.get(decodeURIComponent(url.pathname.split('/')[3]));
    if (!found || found.role === 'guest') return send(res, 404, { error: { code: 'not_found', message: 'tenant' } });
    return send(res, 200, { members: [{ uid: state.session.uid, role: found.role }] });
  });
  // ワークスペースを作る（デスクトップは POST /v1/tenants、ブラウザー版は POST /session/workspaces。どちらも { name }）。作った人が owner の組織になる。
  // 本物の Plus と同じく、デスクトップには作ったもの、ブラウザー版には所属の一覧を 201 で返す。createFail に { status, body } を入れると次の 1 回がその誤り
  plus.route('POST', /^\/(?:v1\/tenants|session\/workspaces)$/, async (req, res) => {
    const text = await readBody(req);
    const body = text ? JSON.parse(text) : {};
    if (!authorized(req)) return send(res, 401, { error: { code: 'unauthenticated', message: 'sign in' } });
    state.operations.push({ operation: 'tenant.create', body, ...via(req) });
    if (state.createFail) {
      const { status, body: failure } = state.createFail;
      state.createFail = null;
      return send(res, status, failure);
    }
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name) return send(res, 400, { error: { code: 'bad_request', message: 'name' } });
    const made = addWorkspace({ name, role: 'owner', unpaid: state.createUnpaid });
    state.createUnpaid = false;
    return viaSession(req) ? send(res, 201, { tenants: sessionTenants() })
      : send(res, 201, { id: made.tenantId, kind: made.kind, name, role: made.role });
  });
  plus.route('POST', new RegExp('^/(?:v1|session)/tenants/[^/]+/workspace$'), (req, res, url) => {
    if (!authorized(req)) return send(res, 401, { error: { code: 'unauthenticated', message: 'sign in' } });
    const found = workspaces.get(decodeURIComponent(url.pathname.split('/')[3]));
    // 支払い待ちの組織（unpaid）は、本物の Plus と同じく支払うまで開かない
    if (found?.unpaid) return send(res, 403, { error: { code: 'not_plus', message: 'not plus' } });
    return found ? send(res, 200, { workspace_id: found.workspaceId }) : send(res, 404, { error: { code: 'not_found', message: 'tenant' } });
  });
  plus.route('POST', /^\/(?:v1|session)\/workspace-data(?:-v2)?\/[A-Za-z]+$/, async (req, res, url) => {
    state.workspaceDataPaths.push(url.pathname);
    const [, , api, operation] = url.pathname.split('/');
    if (api === 'workspace-data') {
      if (!legacyWorkspaceData) return send(res, 426, { error: { code: 'update_required' } });
      if (operation === 'saveDefinition') return send(res, 404, { error: { code: 'not_found' } });
    }
    return handle(req, res, (store, body, workspace) => {
      state.operations.push({ operation, body, authorization: req.headers.authorization, ...via(req) });
      if (body.scope?.tenantId !== workspace.tenantId || body.scope?.workspaceId !== workspace.workspaceId) throw new WorkspaceError('NOT_FOUND', 'scope');
      if (writes.has(operation) && workspace.deleteAt) throw new WorkspaceError('READ_ONLY', 'workspace_read_only');
      if (writes.has(operation) && workspace.stage !== 'write') throw new WorkspaceError('FORBIDDEN', 'stage');
      if (structural.has(operation) && workspace.role === 'guest') throw new WorkspaceError('FORBIDDEN', 'role');
      if (operation === 'saveDefinition') {
        const before = store.getDatabase({ id: body.id }).revision;
        const saved = store.saveDatabase({ id: body.id, ifRevision: body.ifRevision,
          properties: body.properties, views: body.views, requestId: body.requestId });
        if (saved.revision !== before) tellDatabase(store, workspace, 'saveDefinition', { databaseId: body.id }, saved);
        return saved;
      }
      if (!operations[operation]) throw new WorkspaceError('INVALID', 'operation');
      const result = operations[operation](store, body, workspace);
      tellDatabase(store, workspace, operation, body, result);
      return result;
    }, operation);
  });
  // データベースの変更の知らせ（Plus の collab の database_row・database_schema）。開いているデータベースの購読者に届く
  function tellDatabase(store, workspace, operation, body, result) {
    const scope = { tenantId: workspace.tenantId, workspaceId: workspace.workspaceId };
    if (operation === 'saveDefinition') collab.notifyDatabase({ ...scope, databaseId: body.databaseId }, { type: 'database_schema' });
    else if (operation === 'createRow' || operation === 'updateRow') {
      const row = store.getRow({ id: result.id });
      collab.notifyDatabase({ ...scope, databaseId: row.databaseId }, { type: 'database_row', rowId: row.id, version: row.version });
    }
  }
  // データベースの変更の知らせに使う接続券（Plus の POST .../databases/{id}/connection-ticket）。読むだけの券
  plus.route('POST', new RegExp('^/(?:v1|session)/tenants/[^/]+/workspaces/[^/]+/databases/[^/]+/connection-ticket$'), async (req, res, url) => {
    const [, , , tenant, , workspace, , databaseId] = url.pathname.split('/').map(decodeURIComponent);
    return handle(req, res, (store, body, found) => {
      state.operations.push({ operation: 'database.ticket', databaseId, authorization: req.headers.authorization, ...via(req) });
      if (tenant !== found.tenantId || workspace !== found.workspaceId) throw new WorkspaceError('NOT_FOUND', 'scope');
      store.getDatabase({ id: databaseId });
      return { document: databaseDocumentName({ tenantId: tenant, workspaceId: workspace, databaseId }),
        token: collab.ticket({ uid: state.session.uid, name: state.session.name, access: 'read' }), expiresAt: Date.now() + 60_000, access: 'read' };
    }, 'database.ticket', 200, () => workspaces.get(tenant) ?? primary);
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
        || /[\\/\p{Cc}\p{Cs}]/u.test(body.name) || typeof body.content !== 'string' || !body.content) {
        throw new WorkspaceError('INVALID', 'attachment');
      }
      const bytes = Buffer.from(body.content, 'base64');
      if (state.attachmentLimit && bytes.length > state.attachmentLimit) throw new WorkspaceError('CAPACITY', 'file-size');
      const type = bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) ? 'image/png'
        : bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex')) ? 'image/jpeg'
          : bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP' ? 'image/webp' : 'application/octet-stream';
      const saved = store.addAttachment({ requestId: body.requestId, pageId, name: body.name.trim().slice(0, 180), mediaType: type, bytes: body.content });
      return { attachment_id: saved.id, name: saved.name };
    }, 'sharing.addAttachment', 201, () => workspaces.get(tenant) ?? primary);
  });
  // 添付の中身をそのまま返す口（Plus の GET .../pages/{pageId}/attachments/{id}、ブラウザー版はクッキーだけで通る）。
  // 画像（png・jpeg・webp）は種類をそのまま付けて inline、それ以外は octet-stream の保存扱い。画面の <img> はこの同じ生成元の住所を読む
  // （ブラウザー版の CSP は img-src 'self' で、bytes から作った blob: は出せない）
  plus.route('GET', new RegExp('^/session/tenants/[^/]+/workspaces/[^/]+/pages/[^/]+/attachments/[^/]+$'), (req, res, url) => {
    const [, , , tenant, , workspace, , pageId, , id] = url.pathname.split('/').map(decodeURIComponent);
    state.operations.push({ operation: 'attachment.download', pageId, id, tenant, workspace, ...via(req) });
    if (!hasCookie(req)) return send(res, 401, { error: { code: 'unauthenticated', message: 'sign in' } });
    const found = workspaces.get(tenant) ?? primary;
    try {
      if (tenant !== found.tenantId || workspace !== found.workspaceId) throw new WorkspaceError('NOT_FOUND', 'scope');
      const attachment = withStore(store => store.getAttachment({ id }), found);
      if (attachment.pageId !== pageId || state.storage.trashed.has(id)) throw new WorkspaceError('NOT_FOUND', 'attachment');
      const inline = ['image/png', 'image/jpeg', 'image/webp'].includes(attachment.mediaType);
      res.writeHead(200, { 'content-type': inline ? attachment.mediaType : 'application/octet-stream',
        'content-disposition': inline ? 'inline' : 'attachment', 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff',
        'content-security-policy': "default-src 'none'; sandbox" });
      return res.end(Buffer.from(attachment.bytes, 'base64'));
    }
    catch (error) {
      if (error instanceof WorkspaceError) return send(res, statusOf[error.code] ?? 404, { error: { code: 'not_found', message: 'attachment' } });
      throw error;
    }
  });
  // ブロックを外したことを伝える（Plus の POST .../pages/{pageId}/sharing/attachments/{id}/release）。参照を数える口:
  // どこかのページの本文（持ち主のページに限らない）がまだその添付を使っていれば、何もせず { trashed: false }。
  // どこからも使われなくなっていれば、7 日のごみ箱に入れて { trashed: true }（容量には数えない）。ごみ箱にある・知らない添付は 404。
  // ごみ箱が持ち主の容量を超えて古いファイルが完全に消えたときだけ { trashPurged: { files, bytes } } が付く（state.storage.trashPurged に入れた 1 回分）。
  // ごみ箱に入った添付は、ページの references では「在るが読めない」（null）になり、ブロックは「ファイルを表示できません」の行になる
  plus.route('POST', new RegExp('^/(?:v1|session)/tenants/[^/]+/workspaces/[^/]+/pages/[^/]+/sharing/attachments/[^/]+/release$'), async (req, res, url) => {
    const [, , , tenant, , workspace, , pageId, , , id] = url.pathname.split('/').map(decodeURIComponent);
    return handle(req, res, (store, body, found) => {
      state.operations.push({ operation: 'attachment.release', pageId, id, tenant, workspace, authorization: req.headers.authorization, ...via(req) });
      if (tenant !== found.tenantId || workspace !== found.workspaceId) throw new WorkspaceError('NOT_FOUND', 'scope');
      if (found.stage !== 'write') throw new WorkspaceError('FORBIDDEN', 'stage');
      let attachment;
      try { attachment = store.getAttachment({ id }); } catch { throw new WorkspaceError('NOT_FOUND', 'attachment'); }
      if (state.storage.trashed.has(id)) throw new WorkspaceError('NOT_FOUND', 'attachment');
      const used = store.listPages({ all: true, showInternal: true }).some(page => {
        try { return JSON.stringify(store.getPage({ id: page.id }).blocks ?? []).includes(`"attachmentId":${JSON.stringify(id)}`); } catch { return false; }
      });
      if (used) return { trashed: false };
      state.storage.trashed.set(id, attachment.size);
      state.hiddenReferences.add(id);
      const { usage } = state.storage;
      usage.usedBytes = Math.max(0, usage.usedBytes - attachment.size);
      usage.filesBytes = Math.max(0, usage.filesBytes - attachment.size);
      const { trashPurged } = state.storage;
      state.storage.trashPurged = null;
      return trashPurged ? { trashed: true, trashPurged } : { trashed: true };
    }, 'attachment.release', 200, () => workspaces.get(tenant) ?? primary);
  });
  // ページの共有の口（Plus の page-sharing-routes・grants）。state.sharing に入れた中身をそのまま返し、受けた要求を state.operations に積む。
  // 画面の試験ではなく、ホストの中継（経路・問い合わせ・本文・認証）を確かめるための最小の模擬。権限の判定はしない（Plus の側の仕事）
  const sharingPath = /^\/(?:v1|session)\/tenants\/([^/]+)\/(?:workspaces\/([^/]+)\/pages\/([^/]+)\/(grants|sharing(?:\/[a-z]+(?:\/[^/]+)?(?:\/reissue)?)?)|(page-sharing-policy))$/;
  state.sharing = { policy: { webPublishing: true, guestInvites: true }, publications: [], grants: [], people: [], roles: [] };
  for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) {
    plus.route(method, sharingPath, async (req, res, url) => {
      const match = sharingPath.exec(url.pathname);
      const text = await readBody(req);
      if (!authorized(req)) return reject(res, 401, 'FORBIDDEN');
      const body = text ? JSON.parse(text) : undefined;
      const [, tenant, workspace, pageId, tail, policy] = match;
      state.operations.push({ operation: 'page-sharing', method, tail: tail ?? policy, query: url.search, body, tenant, workspace, pageId,
        authorization: req.headers.authorization, ...via(req) });
      const { sharing } = state;
      // state.sharing.fail = { status, code, message }: 次の 1 回だけ、Plus が理由（message）つきで断る
      if (sharing.fail) {
        const { status, code, message } = sharing.fail;
        sharing.fail = null;
        return send(res, status, { error: { code, message } });
      }
      if (policy) return send(res, 200, sharing.policy);
      if (tail === 'sharing/candidates') return send(res, 200, { people: sharing.people, roles: sharing.roles, invite: null });
      if (/^sharing\/publications\/[^/]+\/reissue$/.test(tail)) {
        if (body && Object.keys(body).length) return reject(res, 400, 'INVALID');
        return send(res, 200, { id: tail.split('/')[2], url: 'https://example.invalid/p/reissued' });
      }
      return send(res, 200, tail === 'grants' ? { restricted: false, grants: sharing.grants, memberDefault: null } : { publications: sharing.publications });
    });
  }
  // ごみ箱から戻す（Plus の POST /v1/tenants/{tenantId}/storage/restore { ids }）。答えは { restored, restoredBytes, usage }。
  // 戻して上限を超えるなら 413 workspace_storage_limit（何も戻さない）。書く POST なので、ブラウザー版は CSRF のトークンを要る
  plus.route('POST', new RegExp('^/(?:v1|session)/tenants/[^/]+/storage/restore$'), async (req, res, url) => {
    const tenant = storageTenant(url);
    const text = await readBody(req);
    const body = text ? JSON.parse(text) : {};
    if (!authorized(req)) return send(res, 401, { error: { code: 'unauthenticated', message: 'sign in' } });
    state.operations.push({ operation: 'storage.restore', tenant, body, authorization: req.headers.authorization, ...via(req) });
    if (!workspaces.has(tenant)) return send(res, 404, { error: { code: 'not_found', message: 'tenant' } });
    if (!Array.isArray(body.ids) || !body.ids.length || body.ids.some(id => typeof id !== 'string')) {
      return send(res, 400, { error: { code: 'bad_request', message: 'ids' } });
    }
    if (state.storage.restoreFail) {
      const { status, body: failure } = state.storage.restoreFail;
      state.storage.restoreFail = null;
      return send(res, status, failure);
    }
    const ids = body.ids.filter(id => state.storage.trashed.has(id));
    const restoredBytes = ids.reduce((sum, id) => sum + state.storage.trashed.get(id), 0);
    const { usage } = state.storage;
    if (usage.usedBytes + restoredBytes > usage.limitBytes) {
      return send(res, 413, { error: { code: 'workspace_storage_limit',
        message: '保存容量が足りないため、ごみ箱のファイルを戻せません。不要なファイルを消すか、容量を追加してください。' } });
    }
    for (const id of ids) { state.storage.trashed.delete(id); state.hiddenReferences.delete(id); }
    usage.usedBytes += restoredBytes;
    usage.filesBytes += restoredBytes;
    return send(res, 200, { restored: ids.length, restoredBytes, usage: usageOf() });
  });
  // ストレージの使用量（Plus の GET /v1/tenants/{tenantId}/storage/usage）。残りと警告の段階（80/95/100）は、使った byte 数から決める
  const usageOf = () => {
    const { usage } = state.storage;
    const remainingBytes = Math.max(0, usage.limitBytes - usage.usedBytes);
    const percent = (usage.usedBytes / usage.limitBytes) * 100;
    return { ...usage, remainingBytes, warningPercent: percent >= 100 ? 100 : percent >= 95 ? 95 : percent >= 80 ? 80 : 0 };
  };
  const storageTenant = url => decodeURIComponent(url.pathname.split('/')[3]);
  plus.route('GET', new RegExp('^/(?:v1|session)/tenants/[^/]+/storage/usage$'), (req, res, url) => {
    const tenant = storageTenant(url);
    state.operations.push({ operation: 'storage.usage', tenant, authorization: req.headers.authorization, ...via(req) });
    // 読むだけの GET は、ブラウザー版ではクッキーだけで通る（CSRF のトークンは書く POST に付ける）
    if (!(viaSession(req) ? hasCookie(req) : bearer(req))) return send(res, 401, { error: { code: 'unauthenticated', message: 'sign in' } });
    if (!workspaces.has(tenant)) return send(res, 404, { error: { code: 'not_found', message: 'tenant' } });
    if (state.storage.usageFail) {
      const { status, body } = state.storage.usageFail;
      state.storage.usageFail = null;
      return send(res, status, body);
    }
    return send(res, 200, usageOf());
  });
  plus.route('POST', new RegExp('^/(?:v1|session)/workspace-page-sync/(authorize|exchange)$'), async (req, res, url) => {
    const operation = 'sync.' + url.pathname.split('/').at(-1);
    return handle(req, res, (store, body, workspace) => {
      state.operations.push({ operation, body, authorization: req.headers.authorization, ...via(req) });
      const { scope } = body;
      const page = store.getPage({ id: scope.pageId });
      if (page.generation !== scope.generation) throw new WorkspaceError('GENERATION', 'generation');
      if (operation === 'sync.authorize') {
        const access = workspace.stage === 'write' ? 'edit' : 'read';
        return { version: 1, scope, access, ticket: collab.ticket({ uid: state.session.uid, name: state.session.name, access }) };
      }
      // like Plus: a reader may pull, never push
      if (body.update !== undefined && workspace.stage !== 'write') throw new WorkspaceError('FORBIDDEN', 'stage');
      const newer = state.newerDocs.get(scope.pageId);
      if (newer) {
        if (body.update !== undefined) Y.applyUpdate(newer, fromBase64(body.update));
        const update = body.vector === undefined ? Y.encodeStateAsUpdate(newer) : Y.encodeStateAsUpdate(newer, fromBase64(body.vector));
        return { version: 1, scope, ack: { requestId: body.requestId, durable: true }, update: toBase64(update) };
      }
      if (body.update !== undefined) requirePlusPageFormat(store, scope, body.update);
      const result = store.exchange({ id: scope.pageId, generation: scope.generation, vector: body.vector, update: body.update });
      // like Plus: a saved change is told to everyone listening to the page on collab
      if (body.update !== undefined) collab.notify(scope, { update: body.update });
      return { version: 1, scope, ack: { requestId: body.requestId, durable: true }, update: result.update };
    }, operation);
  });

  // The collab notices (Plus's services/collab on Hocuspocus): a WebSocket at /collab. The client sends Auth(Token) with the page
  // sync ticket, and receives Stateless frames {version, scope, update} after each saved change. state.collab steers it.
  // Presence (Awareness frames) behaves as Plus's collaboration.mjs: the server decides who the person is (the ticket names uid, name and
  // access; `user` is rewritten whatever the client sent), a cursor is kept only for an editor, nothing else is relayed, and every state
  // goes to every connection of the document (the sender included). A ticket for another person: collab.ticket({ uid, name, access }).
  const collab = (() => {
    const wss = new WebSocketServer({ noServer: true });
    const palette = ['#2775bb', '#8b58ab', '#127e74', '#a95735', '#b3366b', '#587a12', '#a65a00', '#4b5bb5'];
    const colorOf = uid => palette[[...uid].reduce((sum, char) => (sum * 31 + char.codePointAt(0)) >>> 0, 0) % palette.length];
    const ticketOf = person => 'fake-ticket:' + Buffer.from(JSON.stringify(person)).toString('base64url');
    /** the person a ticket names (a plain 'fake-ticket' is the signed-in account, who may edit); null = not a ticket this Plus gave */
    const personOf = ticket => {
      if (ticket === 'fake-ticket') return { uid: state.session.uid, name: state.session.name, access: 'edit' };
      if (!ticket.startsWith('fake-ticket:')) return null;
      try { return JSON.parse(Buffer.from(ticket.slice('fake-ticket:'.length), 'base64url').toString('utf8')); } catch { return null; }
    };
    const control = {
      sockets: new Set(),   // { ws, name, person, client, clock, awareness } of authenticated connections
      notices: [],          // { name, message } sent
      deny: null,           // a reason string: the next authentications are refused with it (PermissionDenied)
      paused: false,        // true: saved changes are not told (as while the connection was down)
      ticket: person => ticketOf({ name: 'メンバー', access: 'edit', ...person }),
      /** closes every connection (as Plus restarting); the clients connect again */
      drop() { for (const { ws } of control.sockets) ws.terminate(); control.sockets.clear(); },
      /** closes the connections of one page (as Plus's collab recheck does when the page is gone or no longer readable) */
      closePage(scope, reason = 'NOT_FOUND') {
        const prefix = `t/${scope.tenantId}/w/${scope.workspaceId}/p/${scope.pageId}/g/`;
        for (const entry of [...control.sockets]) if (entry.name.startsWith(prefix)) entry.ws.close(4403, reason);
      },
      notify(scope, message) {
        if (control.paused) return;
        const name = collabDocumentName(scope);
        const frame = encodeFrame(name, 5, JSON.stringify({ version: 1, scope, ...message }));
        control.notices.push({ name, message });
        for (const socket of control.sockets) if (socket.name === name) socket.ws.send(frame);
      },
      /** データベースの知らせ（Plus と同じく、包まない {type, rowId?, version?}） */
      notifyDatabase(scope, message) {
        if (control.paused) return;
        const name = databaseDocumentName(scope);
        const frame = encodeFrame(name, 5, JSON.stringify(message));
        control.notices.push({ name, message });
        for (const socket of control.sockets) if (socket.name === name) socket.ws.send(frame);
      },
    };
    const tell = (name, client, clock, state) => {
      const frame = encodeAwarenessFrame(name, client, clock, state);
      for (const socket of control.sockets) if (socket.name === name) socket.ws.send(frame);
    };
    plus.server?.on('upgrade', (req, socket, head) => {
      if (new URL(req.url, 'http://x').pathname !== '/collab') return;
      wss.handleUpgrade(req, socket, head, ws => {
        let entry;
        ws.on('message', data => {
          const read = frameReader(new Uint8Array(data));
          const name = read.string();
          const type = read.uint();
          if (type === 1 && entry) {
            // one awareness client per connection (the first it names); nothing is relayed before authentication
            for (const { client, clock, state: sent } of readAwareness(read)) {
              if (entry.client === undefined) entry.client = client;
              if (client !== entry.client) continue;
              const { uid, name: shown, access } = entry.person;
              const cursor = access === 'edit' && sent?.cursor && typeof sent.cursor === 'object'
                && typeof sent.cursor.anchor === 'object' && typeof sent.cursor.head === 'object' ? sent.cursor : undefined;
              entry.clock = clock;
              entry.awareness = sent ? { user: { uid, name: shown ?? 'メンバー', color: colorOf(uid), kind: 'person' }, ...(cursor && { cursor }) } : null;
              tell(name, client, clock, entry.awareness);
            }
            return;
          }
          if (type !== 2 || entry) return;
          read.uint();
          const ticket = read.string();
          const person = personOf(ticket);
          if (control.deny || !person || person.access === 'none') {
            ws.send(encodeFrame(name, 2, 1, control.deny ?? 'FORBIDDEN'));
            ws.close(1000);
            return;
          }
          entry = { ws, name, person };
          control.sockets.add(entry);
          ws.send(encodeFrame(name, 2, 2, person.access === 'edit' ? 'read-write' : 'readonly'));
          // who is here already
          for (const other of control.sockets) {
            if (other !== entry && other.name === name && other.awareness) ws.send(encodeAwarenessFrame(name, other.client, other.clock, other.awareness));
          }
        });
        ws.on('close', () => {
          if (!entry) return;
          const wasHere = control.sockets.delete(entry);
          // a closed connection leaves: its state goes null to the others (Hocuspocus does this on close)
          if (wasHere && entry.awareness) tell(entry.name, entry.client, entry.clock + 1, null);
        });
        ws.on('error', () => {});
      });
    });
    control.close = () => { control.drop(); wss.close(); };
    return control;
  })();
  state.collab = collab;
  // ブラウザー版が起動で読む 2 つ: 配布の manifest（api.browser）と GET /session（アカウント・csrf・所属・ページが使えるか）
  plus.route('GET', new RegExp('^/_app/releases/[a-f0-9]{64}/startup\\.json$'), (req, res, url) =>
    send(res, 200, { release: url.pathname.split('/')[3], api: { browser: 1 } }));
  plus.route('GET', '/session', (req, res) => {
    if (!hasCookie(req)) return send(res, 401, { error: { code: 'unauthenticated', message: 'sign in' } });
    const { uid, email, csrf, pagesEnabled, preferredTenant } = state.session;
    return send(res, 200, { accountId: uid, uid, email, csrf, pagesEnabled, appApi: { browser: 1 }, tenants: sessionTenants(),
      ...(preferredTenant && { preferredTenant }) });
  });

  return { state, primary, open, withStore, addWorkspace, removeWorkspace,
    close() { collab.close(); for (const dir of [dataDir, ...extraDirs]) fs.rmSync(dir, { recursive: true, force: true }); } };
}
