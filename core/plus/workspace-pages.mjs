// デスクトップ版の「ページ」「データベース」を Pleiad Plus につなぐ中継（端末のホスト側）。
// 画面は今までどおり同じオリジンの POST /workspace-data/<op> を呼ぶだけで、Plus へは行かない。
// ホストが自分の Plus ログイン（core/plus/session.mjs の client）で Plus の /v1/workspace-data/<op> と
// /v1/workspace-page-sync/* を呼び、画面が読む形（core/workspace-data/store.mjs と同じ形）に直して返す。
// 読む操作はブラウザー版の読み手（web/ui/data/plus-workspace.mjs）をそのまま使う。
// 本文の編集（editBlocks）は、ブラウザー版と同じページ同期（Yjs の exchange）で書く。
// ローカルの SQLite のページはここを通らない（画面から見えない）。ファイルは消さず動かさない。
import { createHash } from 'node:crypto';
import { applyBlockEdit, blocksOf, createPageDocument, ensureBlockIds, isKnownBlock, makeRange, resolveRange } from '../workspace-data/document.mjs';
import { pageSync } from '../workspace-data/sync.mjs';
import { isObject, requireValue, WorkspaceError } from '../workspace-data/validation.mjs';
import { createPlusWorkspaceReader } from '../../web/ui/data/plus-workspace.mjs';
import { PlusError } from './client.mjs';
import { createWorkspaceSelection } from './workspace-selection.mjs';
import { creatableKinds, planDefinition, settingsWithIds } from './workspace-definition.mjs';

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
// Plus の添付の名前は、スラッシュ・円記号・制御文字・サロゲートの片割れを持てず、180 文字まで。画面の file.name をそこに合わせる
function attachmentName(name) {
  let clean = name.replace(/[\\/\p{Cc}\p{Cs}]/gu, '_').trim();
  while (clean.length > 180) clean = Array.from(clean).slice(0, -1).join('');
  return clean;
}
const unsupported = operation => () => { throw new WorkspaceRelayError('UNSUPPORTED', operation + ' is not available with Pleiad Plus pages yet'); };
const fail = (code, message) => { throw new WorkspaceRelayError(code, message); };

/**
 * 画面が「この版の Plus のページでは、この入口を出さない」を決める印（POST /workspace-data/capabilities の答え）。
 * 画面が知らない（古い画面・ローカルのストア）ときは印が無い = 全部出す。中継が持たない操作の入口を出さないための表で、
 * 読み取り専用（readOnly）の見分けとは別。
 * - propertyKinds: 列を足すときに選べる種類
 * - propertyEdit: 今ある列の名前・選択肢・並び・幅の編集（Plus に列の改名・選択肢の編集の操作が無い）
 * - columnWidths: 列の幅（Plus のビューの設定が幅を持たない）
 * - groupBy: 「グループ分け」の項目（Plus のビューの設定が groupBy を持たない）
 * - filterContains: 「含む」の絞り込みを選べる列の種類（Plus は text と multi_select だけ）
 * - transfer: データベースの「インポート」「エクスポート」の入口（中継が取り込み・書き出しの操作を持たない）
 * - structure: false のとき、ページ・データベースを作る・消す・動かす入口を出さない（ゲストとして入っている、読むだけのワークスペース）。
 *   中継が足すのはこの 1 つだけで、pagesCapabilities には無い（出さない = 全部出す）
 * - blocks: 「/」のメニューに出すブロック。Plus のページ形式（collab の page-format）が本文に持てるものだけ。
 *   画像・ファイル・Mermaid・表（Markdown）・リンクしたビューは、本文に書くと 400（unsupported_block）になる。
 *   子ページとデータベース（ページとして作る）は本文のブロックを書かないので残す
 */
export const pagesCapabilities = Object.freeze({
  propertyKinds: [...creatableKinds],
  propertyEdit: false,
  columnWidths: false,
  groupBy: false,
  filterContains: ['text', 'multi_select'],
  transfer: false,
  blocks: ['paragraph', 'heading', 'childPage', 'blockquote', 'horizontalRule', 'bulletList', 'orderedList', 'checklistItem', 'codeBlock', 'databaseView'],
});

/** ワークスペースの切り替えの見出し。ゲストとして入っている所（ページ単位の共有）は、組織と分けて「共有されたページ」に置く */
const groupOf = tenant => tenant.role === 'guest' ? 'shared' : tenant.kind === 'personal' ? 'personal' : 'organization';

/**
 * @param {object} o
 * @param {{ status: Function, client: { request: Function } }} o.session core/plus/session.mjs の createPlusSession の結果
 * @param {{ get: (uid: string) => string | undefined, set: (uid: string, tenantId: string | undefined) => void }} [o.selection]
 *   選んでいるワークスペース（tenant の id）の保管（core/plus/workspace-selection.mjs）。無ければ、この起動の間だけ覚える
 */
export function createPlusWorkspacePages({ session, selection = createWorkspaceSelection({}) }) {
  let scoped; // { uid, wanted, promise }: ログインした人・選んだワークスペースごとの範囲

  async function signedInUid() {
    const { signedIn, uid } = await session.status({ refresh: false });
    if (!signedIn || !uid) throw new WorkspaceRelayError('UNAUTHORIZED', 'Sign in to Pleiad Plus');
    return uid;
  }

  async function listTenants() {
    const { tenants = [] } = await session.client.request('GET', '/v1/tenants');
    return tenants.filter(item => item?.id);
  }

  /** 選んだ所。所属が外れていたら選びを消して個人に戻す。個人が無ければ最初の所 */
  function currentTenant(uid, tenants, wanted) {
    const chosen = wanted ? tenants.find(item => item.id === wanted) : undefined;
    if (wanted && !chosen) selection?.set(uid, undefined);
    return chosen ?? tenants.find(item => item.kind === 'personal') ?? tenants[0];
  }

  async function loadWorkspace() {
    const uid = await signedInUid();
    const wanted = selection?.get(uid);
    if (scoped?.uid !== uid || scoped.wanted !== wanted) {
      const entry = { uid, wanted };
      entry.promise = (async () => {
        const tenants = await listTenants();
        const tenant = currentTenant(uid, tenants, wanted);
        if (!tenant?.id) throw new WorkspaceRelayError('FORBIDDEN', 'Plus workspace unavailable');
        if (wanted && tenant.id !== wanted) entry.wanted = undefined; // 選びを消して個人に戻した
        const { workspace_id: workspaceId } = await session.client.request('POST', `/v1/tenants/${encodeURIComponent(tenant.id)}/workspace`);
        if (!workspaceId) throw new WorkspaceRelayError('NOT_FOUND', 'Plus workspace unavailable');
        return { scope: { tenantId: tenant.id, workspaceId }, tenant };
      })();
      entry.promise.catch(() => { if (scoped === entry) scoped = undefined; });
      scoped = entry;
    }
    return scoped.promise;
  }

  const loadScope = async () => (await loadWorkspace()).scope;

  /** 切り替えの一覧。いつも Plus に聞き直す（組織に入った・外れた・共有された、をすぐ映す） */
  async function workspaces() {
    const uid = await signedInUid();
    const tenants = await listTenants();
    const current = currentTenant(uid, tenants, selection?.get(uid));
    if (!current) throw new WorkspaceRelayError('FORBIDDEN', 'Plus workspace unavailable');
    const status = await session.status({ refresh: false });
    return {
      key: `${uid}:${current.id}`,
      current: current.id,
      ...(status?.email && { email: status.email }),
      items: tenants.map(item => ({ id: item.id, name: String(item.name ?? ''), kind: item.kind === 'personal' ? 'personal' : 'organization',
        role: item.role ?? 'member', group: groupOf(item), writable: item.role !== 'guest' })),
    };
  }

  /** 選びを保管して、その所へ切り替える。切り替えられなければ元に戻して誤りを返す */
  async function selectWorkspace({ id }) {
    requireValue(typeof id === 'string' && id, 'Invalid workspace');
    const uid = await signedInUid();
    const tenants = await listTenants();
    if (!tenants.some(item => item.id === id)) throw new WorkspaceRelayError('NOT_FOUND', 'Workspace not found');
    const previous = selection?.get(uid);
    selection?.set(uid, id);
    try { await loadScope(); }
    catch (error) { selection?.set(uid, previous); throw error; }
    return { key: `${uid}:${id}`, current: id };
  }

  /** 画面の入口の出し分けの印。読むだけのワークスペース（ゲスト）は、ページ・データベースを作る・消す・動かす入口を出さない */
  async function capabilities() {
    try {
      const { tenant } = await loadWorkspace();
      return tenant.role === 'guest' ? { ...pagesCapabilities, structure: false } : pagesCapabilities;
    } catch { return pagesCapabilities; }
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

  /** ページ同期でページの本文（Yjs）を手元に開く。閉じるのは呼んだ側（close は同期の接続と文書を捨てる） */
  async function openDocument(id, meta) {
    const { scope } = await app.loadScope();
    const doc = createPageDocument();
    const sync = pageSync({ doc, scope: { ...scope, pageId: id, generation: meta.generation }, transport: {
      authorize: body => app.syncRequest('authorize', body),
      exchange: body => app.syncRequest('exchange', body),
    } });
    const close = () => { sync.close({ discard: true }); doc.destroy(); };
    try {
      await sync.sync();
      if ([...doc.share.keys()].some(name => name !== 'default')) throw new WorkspaceRelayError('FORBIDDEN', 'Unsupported page document');
    } catch (error) { close(); throw error; }
    return { doc, sync, close };
  }

  async function editBlocks({ id, ifRevision, edits }) {
    requireValue(Array.isArray(edits), 'Block edits must be a list');
    const meta = await send('getPage', { id });
    if (ifRevision !== undefined && meta.revision !== ifRevision) throw new WorkspaceRelayError('CONFLICT', 'Page changed');
    const { doc, sync, close } = await openDocument(id, meta);
    try {
      const results = [];
      // blockId の無いブロックは、読み手が「legacy-<番号>」と呼んでいる。書くときに本物の id を付けて、同じ番号のブロックへ寄せる
      if (edits.some(edit => legacyId.test(edit?.blockId ?? ''))) doc.transact(() => ensureBlockIds(doc));
      const blocks = blocksOf(doc, { includeEmptyText: true });
      const resolve = edit => {
        const index = legacyId.exec(edit.blockId ?? '')?.[1];
        return index === undefined ? edit : { ...edit, blockId: blocks[Number(index)]?.attrs?.blockId ?? edit.blockId };
      };
      // Plus が先に新しい種類のブロックを持つことがある。この版はそれを読めないだけで、壊さない:
      // 中身は読み手がそのまま画面へ渡し、書くときも触らない（blockId も足さない）。そのブロックを指す編集だけを断り、ほかのブロックの編集は通す
      const newer = new Set(blocks.flatMap((block, index) => isKnownBlock(block.type) ? [] : [block.attrs?.blockId ?? 'legacy-' + index]));
      doc.transact(() => {
        for (const edit of edits) {
          requireValue(isObject(edit), 'Invalid block edit');
          const target = resolve(edit);
          requireValue(!newer.has(target.blockId), 'This block comes from a newer version and cannot be edited here');
          results.push(applyBlockEdit(doc, target) ?? null);
        }
      });
      await sync.sync();
      return { page: await pageOf(id), results };
    } finally { close(); }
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

  // 選んだ文字へのコメント。画面は {start:{blockId, leaf, offset}, end} で送る。Plus は文書の相対位置（Yjs）で受けるので、
  // 同期した本文でその位置を作ってから渡す（ローカルのストアの addComment と同じ作り方）。再送は同じ requestId のまま。
  // 返信（threadId）の位置は元のコメントが決める。Plus は返信に range・blockId が付くと 400 にするので、画面が付けてきても外す
  // （画面の返信は、開いたスレッドの範囲と blockId をそのまま持ってくる）
  async function addComment(input) {
    if (input.threadId) {
      const { range, blockId, ...reply } = input;
      return send('addComment', reply);
    }
    if (!input.range) return send('addComment', input);
    const meta = await send('getPage', { id: input.pageId });
    const { doc, close } = await openDocument(input.pageId, meta);
    let range;
    try { range = makeRange(doc, input.range); } finally { close(); }
    return send('addComment', { ...input, range, blockId: input.blockId ?? range.start.blockId });
  }

  // Plus のコメントの行は、投稿者が uid・範囲が文書の相対位置。画面が読む形（ローカルのストアと同じ）にそろえる:
  // - selection: 範囲を今の本文の {blockId, leaf, offset} に直したもの（消えた文字は null）
  // - author: 自分の uid は、画面が自分の名前に使うメールアドレスにする（ほかの人は uid のまま。Plus に人の一覧の口が無い）
  async function listComments(input) {
    const [comments, status] = await Promise.all([send('listComments', input), session.status({ refresh: false })]);
    const mine = status?.signedIn && status.uid && status.email ? { uid: status.uid, email: status.email } : undefined;
    let doc;
    let close = () => {};
    try {
      if (comments.some(comment => comment.range)) {
        const opened = await openDocument(input.pageId, await send('getPage', { id: input.pageId }));
        ({ doc, close } = opened);
      }
      return comments.map(comment => ({ ...comment,
        author: mine && comment.author === mine.uid ? mine.email : comment.author,
        selection: doc && comment.range ? resolveRange(doc, comment.range) : null }));
    } finally { close(); }
  }

  // データベースの一覧（「データベースへのリンク」の候補）。ページの木の kind が database のもの
  async function listDatabases() {
    const pages = await send('listPages', {});
    return pages.filter(page => page.kind === 'database').map(publicPage);
  }

  // 添付ファイル。Plus の添付は共有の添付の口（ページごと・100 MB まで・1 ファイルの上限は使用量の枠）。
  // 画面は {id, pageId, name, mediaType, bytes(base64)} で送る。Plus が決める id を返す（画面は本文の中の参照に使う）。
  async function addAttachment({ id, pageId, name, mediaType, bytes, requestId }) {
    requireValue(typeof pageId === 'string' && pageId && typeof name === 'string' && name.trim() && typeof bytes === 'string' && bytes,
      'Invalid attachment');
    const { tenantId, workspaceId } = await loadScope();
    const path = `/v1/tenants/${encodeURIComponent(tenantId)}/workspaces/${encodeURIComponent(workspaceId)}`
      + `/pages/${encodeURIComponent(pageId)}/sharing/attachments`;
    const created = await post(path, { version: 1, requestId: requestId ?? id ?? derivedRequestId(pageId + name, 'attachment'),
      name: attachmentName(name), content: bytes });
    const attachmentId = created.attachment_id ?? created.id;
    if (!attachmentId) throw new WorkspaceRelayError('UNAVAILABLE', 'Pleiad Plus did not return an attachment id');
    return { id: attachmentId, pageId, name: created.name ?? name, mediaType: mediaType ?? null };
  }

  // 定義の保存。画面は定義まるごとを送るので、今の定義との差を Plus の個別の操作に分けて順に出す。
  // 順は 列を足す → 列の種類を変える → ビューを足す／直す（ビューが新しい列を使うため）。
  // Plus の操作は 1 回ごとに ifRevision を要り、1 回ごとに revision が進むので、毎回読み直して次へ渡す。
  // Plus が決める新しい列・ビューの id は、画面の id との対応 ids にして返す（画面が開き直すのに使う）。
  async function saveDatabase({ id, properties, views, ifRevision }) {
    requireValue(typeof id === 'string' && id && Array.isArray(properties) && Array.isArray(views)
      && Number.isSafeInteger(ifRevision) && ifRevision >= 1, 'Invalid database definition');
    const current = await send('getDatabase', { id });
    if (current.revision !== ifRevision) throw new WorkspaceRelayError('CONFLICT', 'Database definition changed');
    const plan = planDefinition(current, { properties, views }, fail);
    if (!plan.adds.length && !plan.kinds.length && !plan.views.length) return { ...current, ids: {} };
    const ids = {};
    let revision = ifRevision;
    let latest = current;
    let applied = 0;
    const write = async (operation, body) => {
      const result = await send(operation, { ...body, databaseId: id, ifRevision: revision });
      applied += 1;
      latest = await send('getDatabase', { id });
      revision = latest.revision;
      return result;
    };
    try {
      for (const add of plan.adds) {
        const created = await write('addProperty', { name: add.name, kind: add.kind, ...(add.labels.length && { options: add.labels }) });
        ids[add.id] = created.id;
      }
      for (const change of plan.kinds) {
        await write('changeProperty', { propertyId: change.id, kind: change.kind, ...(change.labels.length && { options: change.labels }) });
      }
      for (const view of plan.views) {
        const saved = await write('saveView', { ...(view.id && { viewId: view.id }), name: view.name, kind: view.kind,
          settings: settingsWithIds(view.settings, ids) });
        ids[view.screenId] = saved.id;
      }
      return { ...latest, ids };
    } catch (error) {
      if (!applied) throw error;
      // 1 つ以上は保存済み。残りは保存されていない。画面は読み直して今の定義を見せる（「別の変更が保存されました」）
      throw new WorkspaceRelayError('CONFLICT', 'Database definition partly saved');
    }
  }

  const operations = {
    capabilities, workspaces, selectWorkspace,
    // 読む（ブラウザー版と同じ読み手）
    listPages: input => read('listPages', input), getPage: input => read('getPage', input),
    getAttachment: input => read('getAttachment', input), search: input => read('search', input),
    getDatabase: input => read('getDatabase', input), getView: input => read('getView', input),
    resolveView: input => read('resolveView', input), getRow: input => read('getRow', input),
    // 書く
    createPage, updatePage, editBlocks, createDatabase, saveDatabase, createRow, updateRow, addComment, listComments, listDatabases, addAttachment,
    deletePage: ({ id, ifRevision }) => send('deletePage', { id, ifRevision }),
    restorePage: ({ deletionId }) => send('restorePage', { deletionId }),
    resolveComment: input => send('resolveComment', input),
  };
  for (const name of ['exchange', 'parseFormula', 'backlinks',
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
