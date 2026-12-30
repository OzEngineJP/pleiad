// Plus のページ・データベースを「書く」操作の組み立て。デスクトップ版の中継（core/plus/workspace-pages.mjs）と、
// Plus が配るブラウザー版（web/ui/data/plus-workspace.mjs）が、このファイルを同じように使う（コピーは無い）。
// node の機能は使わない（ブラウザーでも読める）。2 つの版の違いは、Plus へ出す口（app）だけ:
//   app.loadScope()                              -> Promise<{ scope: { tenantId, workspaceId } }>
//   app.workspaceRequest(operation, input, opts) -> Plus の workspace-data-v2/<operation>（scope と version は口が足す）
//   app.syncRequest(operation, body, opts)       -> Plus の workspace-page-sync/<authorize|exchange>
//   app.attachmentRequest(pageId, body, opts)    -> 今の範囲の、ページごとの共有の添付の口へ POST
//   app.sharingRequest(method, path, body, opts) -> Plus の /tenants/{t}/… の口（添付の削除・ごみ箱からの復元もここから）
// デスクトップ版の口は Plus のログイン（Bearer）、ブラウザー版の口は同じオリジンの /session/…（セッション + CSRF）。
import { addChildPageBlock, applyBlockEdit, blocksOf, createPageDocument, ensureBlockIds, hasChildPageBlock, insertBlock, isKnownBlock, makeRange,
  moveBlock, removeChildPageBlocks, resolveRange, withPath } from '../workspace-data/document.mjs';
import { pageSync } from '../workspace-data/sync.mjs';
import { isObject, requireValue, WorkspaceError } from '../workspace-data-core/validation.mjs';
import { propertyKinds } from '../workspace-data-core/database.mjs';
import { personName } from '../../web/plus-profile.mjs';
import { tenantKind } from '../../web/workspace-key.mjs';

const statusOf = new Map([['INVALID', 400], ['UNAUTHORIZED', 401], ['FORBIDDEN', 403], ['NOT_FOUND', 404], ['CONFLICT', 409],
  ['GENERATION', 409], ['SCOPE', 409], ['READ_ONLY', 409], ['CAPACITY', 413], ['QUOTA_EXCEEDED', 413], ['UPDATE_REQUIRED', 426], ['UNSUPPORTED', 501], ['UNAVAILABLE', 503]]);
const statusCode = new Map([[400, 'INVALID'], [401, 'UNAUTHORIZED'], [403, 'FORBIDDEN'], [404, 'NOT_FOUND'], [409, 'CONFLICT'],
  [413, 'QUOTA_EXCEEDED'], [426, 'UPDATE_REQUIRED'], [429, 'UNAVAILABLE']]);
// 画面が読み取る名前（pages-store.ts の errorFor）にそろえて返す Plus の誤りの名前。
// READ_ONLY は、削除予定の組織が書き込みを全部断るときの名前（編集の重なりの CONFLICT とは別。再試行では通らない）。
// 名前を持たない古い Plus は同じ 409 を conflict で返すので、そちらは今までどおり CONFLICT になる
export const passthrough = new Set(['CONFLICT', 'NOT_FOUND', 'FORBIDDEN', 'GENERATION', 'SCOPE', 'READ_ONLY', 'QUOTA_EXCEEDED', 'INVALID']);
/** 数式の誤り（FORMULA_SYNTAX など）。手元のストアと同じ名前で、Plus の message（式のどこが違うか）を画面へそのまま渡す */
export const isFormulaError = code => typeof code === 'string' && /^FORMULA_[A-Z_]+$/.test(code);
const legacyId = /^legacy-(\d+)$/;

/** Plus が、ワークスペースの保存容量の上限で断るときの名前（413 の code） */
export const STORAGE_LIMIT = 'workspace_storage_limit';

/**
 * 画面へ返す誤り。status は HTTP の状態、quota は QUOTA_EXCEEDED の上限の情報。
 * detail は、Plus が人に向けて書いた message（保存容量の上限で断るとき。「元に戻す」の通知がそのまま見せる）。message は誤りの名前のまま
 */
export class WorkspaceRelayError extends WorkspaceError {
  constructor(code, message, { quota, detail } = {}) {
    super(code, message);
    this.status = statusOf.get(code) ?? 400;
    if (quota) this.quota = quota;
    if (detail) this.detail = detail;
  }
}

/** 保存容量の上限の誤り（Plus の誤り）から、Plus が書いた人向けの message を取り出す。名前しか無いときは undefined */
export const storageLimitDetail = error => error?.code === STORAGE_LIMIT && typeof error.message === 'string'
  && error.message && error.message !== STORAGE_LIMIT ? error.message : undefined;

/**
 * Plus は、本文に新しく足した参照（添付・ページ・データベースのビュー）が、同じワークスペースに無い・ごみ箱にある・書き手が読めないとき、
 * 400 の invalid_reference で断る。ページ同期の口では理由が message にだけ入る（code は bad_request のまま）ので、どちらも見る。
 * 画面は、ほかの INVALID（形の誤り）と分けて、「リンク先が見つからない・読めない」と伝える
 */
export const INVALID_REFERENCE = 'invalid_reference';
export const isInvalidReference = error => error?.status === 400
  && (error.code === INVALID_REFERENCE || /\binvalid_reference\b/.test(String(error.message ?? '')));

/**
 * Plus が列の種類の変更を断った理由（値を変換できない・数式やビューが使っている）。409 の conflict の message にだけ入るので、
 * 画面がその理由を出せるよう、中継はこの message を残す
 */
export const isPropertyConflict = error => error?.status === 409
  && /^property_(conversion|used_in_formula|used_in_view|name)\b/.test(String(error.message ?? ''));

/**
 * Plus は、先にごみ箱に入れた子のページが残っている親のページの「完全に削除」を、409 の conflict（message は page_has_children）で断る。
 * message は {error:{code,message}} の形なら error.message に、最上位に code・message を置く形なら error.body.message にだけ入る。
 * 画面がその理由を出せるよう、中継はこの message を残す
 */
export const PAGE_HAS_CHILDREN = 'page_has_children';
export const isPageHasChildren = error => error?.status === 409
  && [error.message, error.body?.message, error.body?.error?.message].includes(PAGE_HAS_CHILDREN);

/**
 * ページの共有で Plus が操作を断った理由（共有できなくなる引き継ぎの停止・期限切れの公開の再発行・見えない子を含む公開の再発行）。
 * 409/403 の message にだけ入る（code は conflict/forbidden のまま）ので、画面がその理由を出せるよう、中継はこの message を残す
 */
export const SHARING_REASONS = new Set(['share_lockout', 'publication_expired', 'publication_scope']);
export const sharingReason = error => [403, 409].includes(error?.status) && SHARING_REASONS.has(error.message) ? error.message : undefined;

/** HTTP の状態から、画面が読む誤りの名前を決める（Plus が名前を返さなかったとき） */
export function codeForStatus(status) {
  return status >= 500 ? 'UNAVAILABLE' : statusCode.get(status) ?? 'INVALID';
}

/**
 * 口から来た誤りを、画面が扱う {code, status, quota} にそろえる（Plus の誤りの名前は残す）。
 * 取り消し（AbortError）と、すでに画面の名前を持つ誤りはそのまま返す。名前の無い HTTP の誤りは状態から、つながらない誤りは UNAVAILABLE にする
 */
export function failureOf(error) {
  if (error instanceof WorkspaceError || error?.name === 'AbortError') return error;
  if (isInvalidReference(error)) return new WorkspaceRelayError('INVALID', INVALID_REFERENCE);
  const code = error?.code;
  if (isFormulaError(code)) return new WorkspaceRelayError(code, String(error.message || code));
  if (typeof code === 'string' && (passthrough.has(code) || statusOf.has(code))) return error;
  if (isPropertyConflict(error)) return new WorkspaceRelayError('CONFLICT', String(error.message));
  if (isPageHasChildren(error)) return new WorkspaceRelayError('CONFLICT', PAGE_HAS_CHILDREN);
  if (sharingReason(error)) return new WorkspaceRelayError(codeForStatus(error.status), error.message);
  if (Number.isInteger(error?.status)) return new WorkspaceRelayError(codeForStatus(error.status), typeof code === 'string' ? code : 'request',
    { quota: error.quota, detail: storageLimitDetail(error) });
  if (error instanceof TypeError) return new WorkspaceRelayError('UNAVAILABLE', 'Pleiad Plus cannot be reached');
  return error;
}

/** requestId から決まる別の requestId（同じ元なら同じ値。再送を Plus に「同じ要求」と見せる）。WebCrypto なので node でもブラウザーでも同じ値になる */
export async function derivedRequestId(requestId, label) {
  if (!requestId) return undefined;
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(label + ':' + requestId));
  const hex = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

// Plus の添付の名前は、スラッシュ・円記号・制御文字・サロゲートの片割れを持てず、180 文字まで。画面の file.name をそこに合わせる
export function attachmentName(name) {
  let clean = name.replace(/[\\/\p{Cc}\p{Cs}]/gu, '_').trim();
  while (clean.length > 180) clean = Array.from(clean).slice(0, -1).join('');
  return clean;
}

const publicPage = ({ snapshot: _snapshot, databaseViews: _views, ...page }) => page;
const fail = (code, message) => { throw new WorkspaceRelayError(code, message); };

/**
 * Plus とローカルのストアで異なる操作を、ページとデータベースの画面に伝える。
 * - propertyKinds: 列を足すときに選べる種類
 * - propertyEdit: 列の削除・並べ替え（Plus の画面では提供しない）
 * - columnWidths: 列の幅（Plus の画面では変更できない）
 * - filterContains: 「含む」の絞り込みを選べる列の種類（Plus は text と multi_select だけ）
 * - transfer: データベースの「インポート」「エクスポート」の入口（取り込み・書き出しの操作が無い）
 * - rowReorderEnd: 行を末尾へ移す操作。Plus の updateRow は beforeId（どの行の前か）だけなので false。
 * - structure: false のとき、ページ・データベースを作る・消す・動かす入口を出さない（ゲストとして入っている、読むだけのワークスペース。削除予定の組織）。
 *   capabilitiesFor が足すのはこの 1 つだけで、pagesCapabilities には無い（出さない = 全部出す）
 * - attachmentTrash: 画像・ファイルのブロックの「ファイルを削除」（Plus の添付はごみ箱に 7 日残り、元に戻せる）。ローカルのストアにはごみ箱が無いので、
 *   ほかの印と逆に true のときだけ出す（無い = 出さない）
 * - blocks: 「/」のメニューに出すブロック。Plus のページ形式（collab の page-format。Plus 側の workspace-page-sync の文書の取り決め）が
 *   本文に持てるもの。画像・ファイル（addAttachment で上げた添付の id）・Mermaid・表（Markdown）・子ページ・リンクしたビュー（'linked'。
 *   本文の databaseView ブロック、display が linked）・ノートテイカー（'notetaker'。録るのはブロックを置いた PC で、本文には記録の attrs だけが入る。
 *   docs/specs/host.md）を含む。それより古い Plus は新しい種類を 400（unsupported_block）で断るので、
 *   この表は Plus がその取り決めを配ってから出す。データベース（'databaseView'）はページとして作るので、本文のブロックを書かない
 */
export const pagesCapabilities = Object.freeze({
  propertyKinds: [...propertyKinds],
  propertyEdit: false,
  propertyChange: true,
  columnWidths: false,
  groupBy: true,
  subItems: true,
  viewDelete: true,
  filterContains: ['text', 'multi_select'],
  transfer: false,
  rowReorderEnd: false,
  sharing: true,
  attachmentTrash: true,
  blocks: ['paragraph', 'heading', 'childPage', 'blockquote', 'horizontalRule', 'bulletList', 'orderedList', 'checklistItem', 'image', 'file', 'codeBlock',
    'mermaid', 'markdownTable', 'databaseView', 'linked', 'notetaker'],
});

/**
 * 削除予定の組織（Plus が /session の tenants に deleteAt を付ける）と、契約が終わって読むだけの期間の個人（deleteAt は読める期限で、
 * 物は消えない）。Plus は書き込みを全部断るので、画面は書く入口を出さない。
 * deleteAt を知らない古い Plus は付けないので、その間は今までどおり（入口は出て、書くと READ_ONLY ではなく conflict で断られる）
 */
export const scheduledForDeletion = tenant => typeof tenant?.deleteAt === 'string' && tenant.deleteAt !== '';

/** 選んでいるワークスペース（tenant）の capabilities。ゲスト・削除予定の組織は、ページ・データベースを作る・消す・動かす入口を出さない */
export const capabilitiesFor = tenant => tenant?.role === 'guest' || scheduledForDeletion(tenant)
  ? { ...pagesCapabilities, structure: false } : pagesCapabilities;

/** ワークスペースの切り替えの見出し。ゲストとして入っている所（ページ単位の共有）は、組織と分けて「共有されたページ」に置く */
const workspaceGroup = tenant => tenant.role === 'guest' ? 'shared' : tenantKind(tenant);
/** 画面が「今の所が変わった」と知る印。ログインした人と tenant の組 */
export const workspaceKey = (uid, tenantId) => `${uid}:${tenantId}`;
export const workspaceItem = tenant => ({ id: tenant.id, name: String(tenant.name ?? ''), kind: tenantKind(tenant),
  // Plus が既定の名前を付けた個人のワークスペースは、日本語の名前も返す。どちらを出すかは画面が決める（web/ui/workspace-pages/workspaces.ts）
  ...(typeof tenant.nameJa === 'string' && tenant.nameJa && { nameJa: tenant.nameJa }),
  role: tenant.role ?? 'member', group: workspaceGroup(tenant), writable: tenant.role !== 'guest' && !scheduledForDeletion(tenant),
  // 削除予定の組織は消える日時、読むだけの期間の個人は読める期限（どちらも ISO 8601）。切り替えの一覧が「削除予定」「〜まで」と出す
  ...(scheduledForDeletion(tenant) && { deleteAt: tenant.deleteAt }) });
/** 切り替えの一覧（POST /workspace-data/workspaces の答え） */
export const workspaceList = ({ uid, email, displayName, tenants, current }) => ({
  key: workspaceKey(uid, current), current, ...(email && { email }), ...(displayName && { displayName }), items: tenants.map(workspaceItem),
});

/**
 * ページ同期でページの本文（Yjs）を手元に開く。閉じるのは呼んだ側（close は同期の接続と文書を捨てる）。
 * 本文が 'default' のほかの部分を持つ文書は、この版が読めないので FORBIDDEN
 * @param {object} app 口（上を参照。loadScope と syncRequest を使う）
 * @param {{ id: string, generation: unknown }} meta getPage の答え
 * @param {{ signal?: AbortSignal }} [options]
 */
export async function openPageDocument(app, meta, options) {
  const { scope } = await app.loadScope();
  const doc = createPageDocument();
  const sync = pageSync({ doc, scope: { ...scope, pageId: meta.id, generation: meta.generation }, transport: {
    authorize: body => app.syncRequest('authorize', body, options),
    exchange: body => app.syncRequest('exchange', body, options),
  } });
  const close = () => { sync.close({ discard: true }); doc.destroy(); };
  try {
    await sync.sync();
    if ([...doc.share.keys()].some(name => name !== 'default')) throw new WorkspaceRelayError('FORBIDDEN', 'Unsupported page document');
  } catch (error) { close(); throw error; }
  return { doc, sync, close };
}

/**
 * 画面が読む本文のブロック。blockId の無いブロックは「legacy-<番号>」と呼び、本文に無いデータベースのビューは決まった位置に差し込む
 * @param {import('yjs').Doc} doc
 * @param {Array<{ blockId: string, databaseId: string, viewId: string, position: number, inline?: boolean, fullPage?: boolean }>} [databaseViews]
 */
export function pageBlocks(doc, databaseViews) {
  const blocks = blocksOf(doc, { includeEmptyText: true }).map((block, index) => ({
    ...block, attrs: { ...block.attrs, blockId: block.attrs?.blockId ?? 'legacy-' + index },
  }));
  for (const { blockId, databaseId, viewId, position, inline, fullPage } of databaseViews ?? []) {
    if (fullPage || blocks.some(block => block.attrs.blockId === blockId)) continue;
    blocks.splice(position, 0, { type: 'databaseView', attrs: {
      blockId, databaseId, viewId, display: inline ? 'inline' : 'linked',
    }, content: [] });
  }
  return blocks;
}

/**
 * 本文の外（Plus の page_database_views）にあるデータベースのビューを、読み手が見ている位置（pageBlocks と同じ）のまま本文へ移す。
 * 読み手は差し込んだ番号でブロックを数えるので、移しておけば書くときの番号（at）が読むときと同じになり、ビューも動かせる。
 * 同じ blockId のブロックが本文にあれば、Plus も読み手もそちらを使う（pageBlocks は本文の方を残す）
 * @param {import('yjs').Doc} doc
 * @param {Parameters<typeof pageBlocks>[1]} databaseViews
 */
function placeDatabaseViews(doc, databaseViews) {
  const fragment = doc.getXmlFragment('default');
  const present = new Set(blocksOf(doc).map(block => block.attrs?.blockId));
  for (const { blockId, databaseId, viewId, position, inline, fullPage } of databaseViews ?? []) {
    if (fullPage || present.has(blockId)) continue;
    insertBlock(doc, { type: 'databaseView', attrs: { blockId, databaseId, viewId, display: inline ? 'inline' : 'linked' } },
      Math.min(Math.max(0, Number(position) || 0), fragment.length));
    present.add(blockId);
  }
}

/**
 * 画面の編集を、開いている本文（Yjs）へ 1 つの変更として入れる。返すのは編集ごとの結果。
 * skipMissing: 指すブロックがもう無い編集（ほかの人が先に消した）を飛ばす（共同編集の本文。消した方が勝つ）
 * databaseViews: 読み手が本文に差し込んで見せたビュー（getPage の databaseViews）。編集の前に本文へ移す（placeDatabaseViews）
 * @param {import('yjs').Doc} doc
 * @param {object[]} edits
 * @param {{ skipMissing?: boolean, origin?: unknown, databaseViews?: Parameters<typeof pageBlocks>[1] }} [options]
 */
export function applyPageEdits(doc, edits, { skipMissing = false, origin, databaseViews } = {}) {
  requireValue(Array.isArray(edits), 'Block edits must be a list');
  const results = [];
  // blockId の無いブロックは、読み手が「legacy-<番号>」と呼んでいる。書くときに本物の id を付けて、同じ番号のブロックへ寄せる
  if (edits.some(edit => legacyId.test(edit?.blockId ?? ''))) doc.transact(() => ensureBlockIds(doc), origin);
  const blocks = blocksOf(doc, { includeEmptyText: true });
  const resolve = edit => {
    const index = legacyId.exec(edit.blockId ?? '')?.[1];
    return index === undefined ? edit : { ...edit, blockId: blocks[Number(index)]?.attrs?.blockId ?? edit.blockId };
  };
  // Plus が先に新しい種類のブロックを持つことがある。この版はそれを読めないだけで、壊さない:
  // 中身は読み手がそのまま画面へ渡し、書くときも触らない（blockId も足さない）。そのブロックを指す編集だけを断り、ほかのブロックの編集は通す
  const newer = new Set(blocks.flatMap((block, index) => isKnownBlock(block.type) ? [] : [block.attrs?.blockId ?? 'legacy-' + index]));
  doc.transact(() => {
    if (databaseViews?.length) placeDatabaseViews(doc, databaseViews);
    for (const [index, edit] of edits.entries()) {
      try {
        requireValue(isObject(edit), 'Invalid block edit');
        const target = resolve(edit);
        requireValue(!newer.has(target.blockId), 'This block comes from a newer version and cannot be edited here');
        results.push(applyBlockEdit(doc, target) ?? null);
      } catch (error) {
        // どの編集が断られたかを、送った並びの番号で添える（edits[2]: …）
        if (!skipMissing || error?.code !== 'NOT_FOUND') throw withPath(error, `edits[${index}]`);
        results.push(null);
      }
    }
  }, origin);
  return results;
}

/**
 * 書く操作（と、書く操作が使う読み）の組み立て。画面の POST /workspace-data/<operation> の入力を受けて、Plus の個別の操作に分けて出す。
 * 返す操作は (input, { signal }) の形で、誤りは Plus の誤りのまま（failureOf を通すのは呼び出し側）。
 * @param {object} o
 * @param {object} o.app 口（上を参照）
 * @param {(operation: string, input: object, options?: object) => Promise<any>} o.read 画面が読む形で返す読み手（getRow に使う）
 * @param {() => Promise<{ uid: string, email: string, displayName?: string } | undefined>} [o.identity]
 *   自分の uid とメールアドレス、あれば本人が決めた表示名（コメントの投稿者名に使う。表示名が無ければメールアドレス）
 */
export function createPlusWorkspaceOperations({ app, read, identity = async () => undefined }) {
  // 同じ requestId の作り直し（つながらなかったときの再送）は、同じ入力でないと Plus が「別の入力」と断る。
  // 末尾の位置は最初に決めた値を覚えて、再送でも変えない。
  const positions = new Map();
  async function pageSharing({ pageId, action, id, body }, options) {
    const routes = {
      settings: ['GET', '/sharing'], publish: ['POST', '/sharing/publications'],
      stop: ['DELETE', '/sharing/publications/:id'], reissue: ['POST', '/sharing/publications/:id/reissue'],
      candidates: ['GET', '/sharing/candidates'], invite: ['POST', '/sharing/guests'],
      guest: ['PATCH', '/sharing/guests/:id'], revoke: ['DELETE', '/sharing/guests/:id'],
      grants: ['GET', '/grants'], grant: ['PUT', '/grants'], inherit: ['PATCH', '/grants'],
      policy: ['GET', null], setPolicy: ['PATCH', null],
    };
    requireValue(Object.hasOwn(routes, action), 'Invalid sharing operation');
    const [method, route] = routes[action];
    const { scope } = await app.loadScope();
    let path = '/tenants/' + encodeURIComponent(scope.tenantId);
    if (route === null) path += '/page-sharing-policy';
    else {
      const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
      requireValue(typeof pageId === 'string' && uuid.test(pageId), 'Invalid page');
      if (route.includes(':id')) requireValue(typeof id === 'string' && uuid.test(id), 'Invalid sharing id');
      path += '/workspaces/' + encodeURIComponent(scope.workspaceId) + '/pages/' + pageId + route.replace(':id', () => id);
    }
    // 人の検索は GET なので、入力の文字は問い合わせ（?q=）に載せる。Plus は 254 字までを受ける。
    if (action === 'candidates') {
      const text = typeof body?.q === 'string' ? body.q : '';
      return await app.sharingRequest(method, path + '?q=' + encodeURIComponent(text), undefined, options) ?? {};
    }
    return await app.sharingRequest(method, path, body, options) ?? {};
  }

  const contextOf = (options = {}) => {
    const send = (operation, input) => app.workspaceRequest(operation, input, options);
    return { options, send, pageOf: async id => publicPage(await send('getPage', { id })) };
  };
  const bound = run => (input, options) => run(input ?? {}, contextOf(options));

  async function removeQuietly({ send }, id) {
    try { const page = await send('getPage', { id }); await send('deletePage', { id, ifRevision: page.revision }); } catch { /* 片付けられなくても元の誤りを返す */ }
  }
  /** Plus は画面が決めた id を使う。使わない古い Plus なら、作ったものを片付けて「まだ使えない」と返す */
  async function sameId(context, created, id) {
    if (!id || created.id === id) return created;
    await removeQuietly(context, created.id);
    throw new WorkspaceRelayError('UNAVAILABLE', 'Pleiad Plus does not accept page ids yet');
  }

  async function positionFor({ send }, parentId, requestId) {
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

  async function createPage({ id, parentId = null, title = '', requestId }, context) {
    const position = await positionFor(context, parentId, requestId);
    const created = await context.send('createPage', { id, parentId, title, position, requestId });
    return publicPage(await sameId(context, created, id));
  }

  /**
   * 子ページは、ツリーの 1 行であり、親の本文のブロックでもある。Plus のサーバーは本文に触れないので、動かす・消す・戻すときに、
   * 親の本文のブロックをここで合わせる（手元のストアは、自分の中で同じことをする）。
   * `when` が false の本文には触らない（同期もしない）。読めない・書けない親は飛ばす（ページの操作そのものは成功させる。
   * 復元だけは再試行できるよう、同期の失敗を返す）。返すのは `change` の答え（飛ばしたら undefined）
   */
  async function editBody(parentId, { when, change, required = false }, { options, send }) {
    if (!parentId) return undefined;
    try {
      const meta = await send('getPage', { id: parentId });
      const { doc, sync, close } = await openPageDocument(app, meta, options);
      try {
        if (!when(doc)) return undefined;
        let result;
        doc.transact(() => {
          if (meta.databaseViews?.length) placeDatabaseViews(doc, meta.databaseViews);
          result = change(doc);
        });
        await sync.sync();
        return result ?? true;
      } finally { close(); }
    } catch (error) {
      if (required) throw error;
      return undefined;
    }
  }
  const dropChild = pageId => ({ when: doc => hasChildPageBlock(doc, pageId), change: doc => removeChildPageBlocks(doc, pageId) });
  const placeChild = (pageId, where) => ({ when: doc => !hasChildPageBlock(doc, pageId), change: doc => addChildPageBlock(doc, pageId, where) });
  const dropped = app.deletedLinks ?? new Map();
  const linkKeys = async deletionId => {
    const { scope } = await app.loadScope();
    const prefix = [scope.tenantId, scope.workspaceId];
    return { index: JSON.stringify(prefix), key: JSON.stringify([...prefix, deletionId]) };
  };
  // 本文のブロックで見せるのは、ふつうのページだけ（行・データベース・ページの中のデータベースは見せない）
  const shownAsBlock = page => page.kind === 'page' && !page.inline;

  async function updatePage({ id, title, parentId, position, ifRevision }, context) {
    const { send, pageOf } = context;
    let revision = ifRevision;
    const current = async () => revision ?? (await pageOf(id)).revision;
    if (title !== undefined) {
      await send('renamePage', { id, title, ifRevision: await current() });
      revision = undefined;
    }
    if (parentId !== undefined || position !== undefined) {
      const page = await pageOf(id);
      const to = parentId === undefined ? page.parentId : parentId;
      await send('movePage', { id, parentId: to, position: position ?? page.position, ifRevision: revision ?? page.revision });
      if ((page.parentId ?? null) !== (to ?? null)) {
        await editBody(page.parentId, dropChild(id), context);
        if (shownAsBlock(page)) await editBody(to, placeChild(id), context);
      }
    }
    return pageOf(id);
  }

  async function deletePage({ id, ifRevision, requestId }, context) {
    const page = await context.pageOf(id).catch(() => undefined);
    const result = await context.send('deletePage', { id, ifRevision, ...(requestId && { requestId }) });
    if (page?.parentId && page.kind !== 'row' && result?.deletionId) {
      const { key } = await linkKeys(result.deletionId);
      await editBody(page.parentId, {
        when: doc => hasChildPageBlock(doc, id),
        change(doc) {
          const block = removeChildPageBlocks(doc, id);
          // Save before sending the removal. A failed write leaves the parent's copy intact.
          dropped.set(key, { pageId: id, parentId: page.parentId, pageIds: result.pageIds, ...block });
        },
      }, context);
    }
    return result;
  }

  // Index only restorations in progress. The server rejects links to pages still in the trash.
  function forgetLink(index, key) {
    const remaining = (dropped.get(index) ?? []).filter(item => item !== key);
    if (remaining.length) dropped.set(index, remaining);
    else dropped.delete(index);
    dropped.delete(key);
  }

  const syncing = new Map();
  async function finishLink(index, key, link, page, context) {
    if (syncing.has(key)) return syncing.get(key);
    if (page.parentId !== link.parentId) return forgetLink(index, key);
    const place = placeChild(link.pageId, { at: link.index, blockId: link.blockId });
    const sync = editBody(link.parentId, { ...place, required: true }, context)
      .then(() => forgetLink(index, key)).finally(() => syncing.delete(key));
    syncing.set(key, sync);
    return sync;
  }

  async function listPages(input, context) {
    const pages = await context.send('listPages', input);
    if (!input.all) return pages;
    const { index } = await linkKeys();
    const pending = dropped.get(index);
    if (!Array.isArray(pending)) return pages;
    for (const key of pending) {
      const link = dropped.get(key);
      const page = link && pages.find(item => item.id === link.pageId);
      if (!page) continue;
      // Never block the tree on a failed sync. The next reload will retry it.
      try { await finishLink(index, key, link, page, context); } catch { /* keep pending */ }
    }
    return pages;
  }

  async function restorePage({ deletionId }, context) {
    const { index, key } = await linkKeys(deletionId);
    const link = dropped.get(key);
    if (!link) return context.send('restorePage', { deletionId });
    const pending = dropped.get(index) ?? [];
    if (!pending.includes(key)) dropped.set(index, [...pending, key]);
    // The server consumes the deletion on restore. After an interrupted sync, only the parent is left to repair.
    const existing = await context.pageOf(link.pageId).catch(() => undefined);
    const result = existing ? { restored: true, pageIds: link.pageIds, page: existing } : await context.send('restorePage', { deletionId });
    const restored = result.page ?? await context.pageOf(link.pageId);
    await finishLink(index, key, link, restored, context);
    return result;
  }

  // ページの中のデータベース（inline）は、Plus が本文の外の先頭（page_database_views の position 0）に置く。
  // 手元のストアと同じく、頼まれた位置（blockAt。無ければ末尾）の本文のブロックにして返す（blockId はそのブロック）。
  // 置けなくてもデータベースは作ってあるので、置き場は Plus の既定（先頭）のまま返す
  async function createDatabase({ id, parentId = null, title = '', inline = false, views, blockAt, requestId }, context) {
    const created = await context.send('createDatabase', { id, parentId, title, inline: Boolean(inline),
      initialView: views?.[0]?.kind === 'board' ? 'board' : 'table', requestId });
    await sameId(context, created, id);
    const placed = inline && parentId ? await placeInlineDatabase(parentId, created.id, blockAt, context) : undefined;
    return { page: { ...await context.pageOf(created.id), inline: Boolean(inline) }, ...(placed && { blockId: placed }) };
  }

  async function placeInlineDatabase(parentId, databaseId, blockAt, { options, send }) {
    const meta = await send('getPage', { id: parentId });
    const view = meta.databaseViews?.find(item => item.databaseId === databaseId && !item.fullPage);
    if (!view) return undefined;
    const { doc, sync, close } = await openPageDocument(app, meta, options);
    try {
      const present = blocksOf(doc).some(block => block.attrs?.blockId === view.blockId);
      // 再送（同じ requestId）で、もう本文にあるなら動かさない
      if (present) return view.blockId;
      // blockAt は、作る前の本文（読み手が見ている並び）での位置。移したビューを一度外した並びへ、その位置で入れ直す
      doc.transact(() => {
        placeDatabaseViews(doc, meta.databaseViews);
        const last = doc.getXmlFragment('default').length - 1;
        moveBlock(doc, view.blockId, Number.isSafeInteger(blockAt) && blockAt >= 0 ? Math.min(blockAt, last) : last);
      });
      await sync.sync();
      return view.blockId;
    } catch { return undefined; } finally { close(); }
  }

  async function editBlocks({ id, ifRevision, edits }, { options, send, pageOf }) {
    requireValue(Array.isArray(edits), 'Block edits must be a list');
    const meta = await send('getPage', { id });
    if (ifRevision !== undefined && meta.revision !== ifRevision) throw new WorkspaceRelayError('CONFLICT', 'Page changed');
    const { doc, sync, close } = await openPageDocument(app, meta, options);
    try {
      const results = applyPageEdits(doc, edits, { databaseViews: meta.databaseViews });
      await sync.sync();
      return { page: await pageOf(id), results };
    } finally { close(); }
  }

  // Plus の createRow は末尾にしか足せない。「この行の前に」と言われたら、足したあとで updateRow の beforeId で動かす
  // （動かせなくても行は足してある。並びだけ末尾のまま）。動かす要求は元の requestId から決めて、再送でも二重にならない。
  async function createRow({ databaseId, title = '', cells, beforeRowId, requestId }, { send }) {
    const created = await send('createRow', { databaseId, title, cells, requestId });
    let version = created.version;
    if (beforeRowId) {
      try {
        const moved = await send('updateRow', { id: created.id, databaseId, beforeId: beforeRowId, ifVersion: created.version,
          requestId: await derivedRequestId(requestId, 'move-row') });
        version = moved.version ?? version;
      } catch { /* 並びは末尾のまま */ }
    }
    return { ...created, version, databaseId, title };
  }

  async function updateRow({ id, databaseId, title, cells, beforeRowId, ifVersion, requestId }, { options, send }) {
    const target = databaseId ?? (await send('getRow', { id })).databaseId;
    await send('updateRow', { id, databaseId: target, title, cells, ifVersion, requestId,
      ...(beforeRowId === undefined ? {} : { beforeId: beforeRowId }) });
    return read('getRow', { id, databaseId: target }, options);
  }

  // 選んだ文字へのコメント。画面は {start:{blockId, leaf, offset}, end} で送る。Plus は文書の相対位置（Yjs）で受けるので、
  // 同期した本文でその位置を作ってから渡す（ローカルのストアの addComment と同じ作り方）。再送は同じ requestId のまま。
  // 返信（threadId）の位置は元のコメントが決める。Plus は返信に range・blockId が付くと 400 にするので、画面が付けてきても外す
  // （画面の返信は、開いたスレッドの範囲と blockId をそのまま持ってくる）
  async function addComment(input, { options, send }) {
    if (input.threadId) {
      const { range, blockId, ...reply } = input;
      return send('addComment', reply);
    }
    if (!input.range) return send('addComment', input);
    const meta = await send('getPage', { id: input.pageId });
    const { doc, close } = await openPageDocument(app, meta, options);
    let range;
    try { range = makeRange(doc, input.range); } finally { close(); }
    return send('addComment', { ...input, range, blockId: input.blockId ?? range.start.blockId });
  }

  // Plus のコメントの行は、投稿者が uid・範囲が文書の相対位置。画面が読む形（ローカルのストアと同じ）にそろえる:
  // - selection: 範囲を今の本文の {blockId, leaf, offset} に直したもの（消えた文字は null）
  // - author: 自分の uid は、画面が自分の名前に使う表示名（本人が決めた名前。ctx.profileChanged が session に書くので、名前を変えた直後の
  //   読み出しから新しい名前）。決めていなければ Plus が読むときに付ける authorName（その人の今の表示名。無ければメールの @ より前）。
  //   authorName の無い（前の版の）Plus の行は、自分のものだけメールの @ より前（personName。メールアドレスそのものは出さない）。
  //   ほかの人は authorName（退会した人は「退会したユーザー」）、無ければ uid のまま。自分の行は読むたびに今の名前で出すだけで、
  //   保存された行（Plus 側の authorName）は書き換えない
  async function listComments(input, { options, send }) {
    const [comments, mine] = await Promise.all([send('listComments', input), identity()]);
    let doc;
    let close = () => {};
    try {
      if (comments.some(comment => comment.range)) {
        const opened = await openPageDocument(app, await send('getPage', { id: input.pageId }), options);
        ({ doc, close } = opened);
      }
      return comments.map(comment => ({ ...comment,
        author: mine && comment.author === mine.uid ? mine.displayName || comment.authorName || personName({ email: mine.email }) : comment.authorName || comment.author,
        selection: doc && comment.range ? resolveRange(doc, comment.range) : null }));
    } finally { close(); }
  }

  // データベースの一覧（「データベースへのリンク」の候補）。ページの木の kind が database のもの
  async function listDatabases(_input, { send }) {
    const pages = await send('listPages', {});
    return pages.filter(page => page.kind === 'database').map(publicPage);
  }

  // 添付ファイル。Plus の添付は共有の添付の口（ページごと・100 MB まで・1 ファイルの上限は使用量の枠）。
  // 画面は {id, pageId, name, mediaType, bytes(base64)} で送る。Plus が決める id を返す（画面は本文の中の参照に使う）。
  async function addAttachment({ id, pageId, name, mediaType, bytes, requestId }, { options }) {
    requireValue(typeof pageId === 'string' && pageId && typeof name === 'string' && name.trim() && typeof bytes === 'string' && bytes,
      'Invalid attachment');
    const created = await app.attachmentRequest(pageId, { version: 1,
      requestId: requestId ?? id ?? await derivedRequestId(pageId + name, 'attachment'), name: attachmentName(name), content: bytes }, options);
    const attachmentId = created.attachment_id ?? created.id;
    if (!attachmentId) throw new WorkspaceRelayError('UNAVAILABLE', 'Pleiad Plus did not return an attachment id');
    return { id: attachmentId, pageId, name: created.name ?? name, mediaType: mediaType ?? null };
  }

  // ブロックを外したことを Plus に伝える（POST …/pages/{pageId}/sharing/attachments/{id}/release）。本文の中のブロックは画面が先に消す。
  // Plus は、そのファイルをまだ使うブロック（同じページの複製・別のページの参照・データベースのファイルの列）が残っていれば何もせず
  // { trashed: false } を返し、どこからも使われなくなったときだけ 7 日のごみ箱に移して { trashed: true } を返す（ごみ箱の間は使用量に数えない）。
  // ごみ箱が持ち主の容量を超えて古いファイルが完全に消えたときは { trashPurged: { files, bytes } } も付くので、形が合うときだけ { trashPurged } で返す。
  async function deleteAttachment({ id, pageId }, { options }) {
    requireValue(typeof pageId === 'string' && pageId && typeof id === 'string' && id, 'Invalid attachment');
    const { scope } = await app.loadScope();
    const answer = await app.sharingRequest('POST', '/tenants/' + encodeURIComponent(scope.tenantId) + '/workspaces/' + encodeURIComponent(scope.workspaceId)
      + '/pages/' + encodeURIComponent(pageId) + '/sharing/attachments/' + encodeURIComponent(id) + '/release', {}, options);
    if (typeof answer?.trashed !== 'boolean') throw new WorkspaceRelayError('UNAVAILABLE', 'Pleiad Plus did not say whether the file was moved to the trash');
    const purged = answer.trashPurged;
    const count = value => Number.isSafeInteger(value) && value >= 0 ? value : undefined;
    const files = count(purged?.files);
    return files === undefined ? { trashed: answer.trashed } : { trashed: answer.trashed, trashPurged: { files, bytes: count(purged.bytes) ?? 0 } };
  }

  // ごみ箱からの復元（Plus の設定 › ストレージの「ゴミ箱」と同じ口: POST /storage/restore）。答えは {restored, restoredBytes, usage}。
  // 容量が足りなければ 413 workspace_storage_limit（本文の message は誤りの detail に残る。ファイルはごみ箱に残ったまま）
  async function restoreAttachment({ ids }, { options }) {
    requireValue(Array.isArray(ids) && ids.length > 0 && ids.length <= 100 && ids.every(id => typeof id === 'string' && id), 'Invalid attachment');
    const { scope } = await app.loadScope();
    return await app.sharingRequest('POST', '/tenants/' + encodeURIComponent(scope.tenantId) + '/storage/restore', { ids }, options) ?? {};
  }

  async function saveDatabase({ id, properties, views, ifRevision, requestId }, context) {
    requireValue(typeof id === 'string' && id && Array.isArray(properties) && Array.isArray(views)
      && Number.isSafeInteger(ifRevision) && ifRevision >= 1, 'Invalid database definition');
    return context.send('saveDefinition', { id, properties, views, ifRevision, requestId: requestId ?? crypto.randomUUID() });
  }

  return {
    // 書く
    createPage: bound(createPage), updatePage: bound(updatePage), editBlocks: bound(editBlocks), createDatabase: bound(createDatabase),
    saveDatabase: bound(saveDatabase), createRow: bound(createRow), updateRow: bound(updateRow), addComment: bound(addComment),
    addAttachment: bound(addAttachment), deleteAttachment: bound(deleteAttachment), restoreAttachment: bound(restoreAttachment),
    pageSharing: bound((input, { options }) => pageSharing(input, options)),
    // requestId があれば、同じ要求の再送を Plus が 1 回の削除として扱う（ページの移動が、途中で止まった削除をやり直すのに使う）
    deletePage: bound(deletePage),
    restorePage: bound(restorePage),
    purgeTrash: bound(async ({ deletionId }, { send }) => {
      const { index, key } = await linkKeys(deletionId);
      const result = await send('purgeTrash', { deletionId });
      forgetLink(index, key);
      return result;
    }),
    resolveComment: bound((input, { send }) => send('resolveComment', input)),
    // 読む（書く操作と同じ組み立ての中で、コメントの本文の位置・自分の名前を直す／データベースの候補を絞る）
    listPages: bound(listPages), listComments: bound(listComments), listDatabases: bound(listDatabases),
  };
}

/**
 * Plus のページにまだ無い操作（取り込み・書き出し・被リンク）。どちらの版も 501 UNSUPPORTED で断る。
 * 画面は capabilities（transfer: false）で入口を出さないので、ふつうは呼ばれない。
 * 数式の確認（parseFormula）は Plus の同じ名前の操作へそのまま出す
 */
export const unsupportedOperations = Object.freeze(['exchange', 'backlinks',
  'exportWorkspace', 'previewWorkspace', 'importWorkspace', 'exportMarkdown', 'importMarkdown', 'previewCsv', 'importCsv', 'exportCsv']);

/** 書く操作の名前（読み取り専用のブラウザー版は、これを受けない） */
export const writeOperations = Object.freeze(['createPage', 'updatePage', 'editBlocks', 'createDatabase', 'saveDatabase', 'createRow',
  'updateRow', 'addComment', 'addAttachment', 'deleteAttachment', 'restoreAttachment', 'deletePage', 'restorePage', 'purgeTrash', 'resolveComment', 'pageSharing']);
