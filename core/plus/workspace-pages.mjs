// デスクトップ版の「ページ」「データベース」を Pleiad Plus につなぐ中継（端末のホスト側）。
// 画面は今までどおり同じオリジンの POST /workspace-data/<op> を呼ぶだけで、Plus へは行かない。
// ホストが自分の Plus ログイン（core/plus/session.mjs の client）で Plus の /v1/workspace-data-v2/<op> と
// /v1/workspace-page-sync/* を呼び、画面が読む形（core/workspace-data/store.mjs と同じ形）に直して返す。
// 読む操作はブラウザー版の読み手（web/ui/data/plus-workspace.mjs）をそのまま使う。
// 書く操作の組み立て（データベースの定義保存・行の挿入位置・requestId・誤りの名前・ページ同期）は、ブラウザー版と同じ
// core/plus/workspace-operations.mjs を使う。ここに残るのは、ホストのログイン（Bearer）で Plus へ出す口と、
// ワークスペースの選び（保管・切り替え）だけ。
// ローカルの SQLite のページはここを通らない（画面から見えない）。ファイルは消さず動かさない。
import { WorkspaceError, requireValue } from '../workspace-data-core/validation.mjs';
import { createPlusWorkspaceReader } from '../../web/ui/data/plus-workspace.mjs';
import { validDisplayName } from '../../web/plus-profile.mjs';
import { PlusError } from './client.mjs';
import { createPlusStorageOperations, storagePath } from './storage.mjs';
import { collabSubscriber, databaseSubscriber } from './live-page.mjs';
import { conversationWorkspaceOfTenant, createWorkspaceSelection, deletedPageLinks } from './workspace-selection.mjs';
import { isPersonalKind, ownPersonalTenant, tenantKind } from '../../web/workspace-key.mjs';
import { INVALID_REFERENCE, STORAGE_LIMIT, WorkspaceRelayError, capabilitiesFor, createPlusWorkspaceOperations, isFormulaError, isInvalidReference,
  isPropertyConflict, isPageHasChildren, PAGE_HAS_CHILDREN, pagesCapabilities, passthrough, codeForStatus, sharingReason, storageLimitDetail, unsupportedOperations, workspaceKey, workspaceList } from './workspace-operations.mjs';

export { WorkspaceRelayError, pagesCapabilities };

/**
 * ログインした人のワークスペース。契約が終わって読むだけの期間の個人も、読める期限（deleteAt）を付けて返すよう Plus に頼む
 * （頼みを知らない古い Plus は、個人を返さない）。AI の利用と設定の入口（model-connection.mjs・settings-link.mjs）には出さないので、
 * そちらは頼まない
 */
export async function listWorkspaceTenants(client, expectedUid) {
  const { tenants = [] } = await client.request('GET', '/v1/tenants?personalRead=1', { expectedUid });
  return tenants.filter(item => item?.id);
}

/** Plus・ページ同期・書き換えの誤りを、画面が扱う {code, status, quota} にする */
export function relayErrorOf(error) {
  if (error instanceof WorkspaceRelayError || error instanceof WorkspaceError) return error;
  if (error instanceof PlusError) {
    if (error.code === 'network') return new WorkspaceRelayError('UNAVAILABLE', 'Pleiad Plus cannot be reached');
    if (error.code === 'unauthenticated') return new WorkspaceRelayError('UNAUTHORIZED', 'Sign in to Pleiad Plus');
    if (isInvalidReference(error)) return new WorkspaceRelayError('INVALID', INVALID_REFERENCE);
    // 保存容量の上限（413）。Plus が書いた人向けの message は detail に残す（名前は QUOTA_EXCEEDED + message に Plus の名前のまま）
    if (error.code === STORAGE_LIMIT) return new WorkspaceRelayError('QUOTA_EXCEEDED', STORAGE_LIMIT, { detail: storageLimitDetail(error) });
    // 添付などの REST の口は、読むだけのワークスペースの断りを {error: {code: 'conflict', message: 'workspace_read_only'}} で返す
    // （編集の重なりの CONFLICT にすると、再試行では通らないことが伝わらない）
    if (error.status === 409 && error.message === 'workspace_read_only') return new WorkspaceRelayError('READ_ONLY', 'workspace_read_only');
    const named = error.body?.code;
    if (isFormulaError(named)) return new WorkspaceRelayError(named, String(error.body.message || named));
    if (typeof named === 'string' && passthrough.has(named)) {
      return new WorkspaceRelayError(named, named, { quota: named === 'QUOTA_EXCEEDED' ? error.body.quota : undefined });
    }
    if (isPropertyConflict(error)) return new WorkspaceRelayError('CONFLICT', error.message);
    if (isPageHasChildren(error)) return new WorkspaceRelayError('CONFLICT', PAGE_HAS_CHILDREN);
    const shared = sharingReason(error);
    if (shared) return new WorkspaceRelayError(codeForStatus(error.status), shared);
    if (error.code === 'not_plus' || error.code === 'account_disabled') return new WorkspaceRelayError('FORBIDDEN', error.code);
    const code = error.status >= 500 || error.code === 'unavailable' ? 'UNAVAILABLE' : codeForStatus(error.status);
    return new WorkspaceRelayError(code, error.code ?? code);
  }
  return error;
}

/**
 * @param {object} o
 * @param {string} [o.dataDir]
 * @param {{ status: Function, client: { request: Function } }} o.session core/plus/session.mjs の createPlusSession の結果
 * @param {{ get: (uid: string) => string | undefined, set: (uid: string, tenantId: string | undefined, kind?: string) => void,
 *   learn?: (uid: string, tenantId: string, kind: string) => void }} [o.selection]
 *   選んでいるワークスペース（tenant の id と種類）の保管（core/plus/workspace-selection.mjs）。無ければ、この起動の間だけ覚える
 * @param {(workspaceId: string | null) => string | null} [o.lastConversation]
 *   そのワークスペースで前に開いていた会話の id（会話の workspaceId で引く。個人は null）。切り替えの答えに lastSessionId として載せる
 * @param {(switched: { tenantId: string, kind: string, lastSessionId: string | null, switchId: number }) => void} [o.onSwitch]
 *   切り替えが通った後に 1 回呼ぶ（ホストが一覧の取り直しの知らせを出す）。素早く 2 回切り替えたときは、最後の切り替えだけ
 *   （古い切り替えの読み直しが後から返っても、新しい選択を古い答えで上書きしない）
 * @param {(operation: string, input: unknown) => unknown} [o.onWrite]
 *   run の操作を Plus へ送る前に呼ぶ（ホストが、入力に出てくるノートテイカーの声の特徴の ref を pin する）。投げたら送らない
 * @param {() => void} [o.onUnreachable] run が UNAVAILABLE（届かない・5xx）で終わったときに呼ぶ
 */
export function createPlusWorkspacePages({ session, dataDir, selection = createWorkspaceSelection({}), connectCollab, fixed, lastConversation, onSwitch, onWrite, onUnreachable }) {
  const lastOf = tenant => {
    const id = lastConversation?.(conversationWorkspaceOfTenant(tenant));
    return id ? { lastSessionId: id } : {};
  };
  let scoped; // { uid, wanted, promise }: ログインした人・選んだワークスペースごとの範囲
  // 切り替えの世代。古い切り替えの後に届いた答えで知らせない。画面は前の世代より小さい番号を古いとして捨てるので、
  // ホストを起動し直しても 0 へ戻らないよう、起動の時刻から数える
  let switchSeq = Date.now();
  let rollback = null; // 選びを書いたが、まだ知らせていない切り替えの前の選び { uid, id, kind }。失敗した最後の切り替えが戻す

  const request = (method, path, options) => session.client.request(method, path,
    fixed ? { ...options, expectedUid: fixed.uid } : options);

  async function signedInUid() {
    const { signedIn, uid } = await session.status({ refresh: false });
    if (!signedIn || !uid) throw new WorkspaceRelayError('UNAUTHORIZED', 'Sign in to Pleiad Plus');
    if (fixed && fixed.uid !== uid) throw new WorkspaceRelayError('FORBIDDEN', 'Pleiad Plus account changed');
    return uid;
  }

  const listTenants = () => listWorkspaceTenants(session.client, fixed?.uid);

  /** 選んだ所。所属が外れていたら選びを消して個人に戻す。個人が無ければ最初の所 */
  function currentTenant(uid, tenants, wanted) {
    const chosen = wanted ? tenants.find(item => item.id === wanted) : undefined;
    if (wanted && !chosen) selection?.set(uid, undefined);
    // 種類を覚える（会話・bot に付ける workspaceId の元。古い版が書き直して落とした種類もここで戻る）
    if (chosen) selection?.learn?.(uid, chosen.id, tenantKind(chosen));
    return chosen ?? ownPersonalTenant(tenants) ?? tenants[0];
  }

  async function loadWorkspace() {
    const uid = await signedInUid();
    const wanted = fixed?.tenantId ?? selection?.get(uid);
    if (scoped?.uid !== uid || scoped.wanted !== wanted) {
      const entry = { uid, wanted };
      entry.promise = (async () => {
        const tenants = await listTenants();
        const tenant = fixed ? tenants.find(item => item.id === wanted) : currentTenant(uid, tenants, wanted);
        if (!tenant?.id) throw new WorkspaceRelayError('FORBIDDEN', 'Plus workspace unavailable');
        if (wanted && tenant.id !== wanted) entry.wanted = undefined; // 選びを消して個人に戻した
        const { workspace_id: workspaceId } = await request('POST', `/v1/tenants/${encodeURIComponent(tenant.id)}/workspace`);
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
    // 個人の所の頭文字に使う表示名は、ここで GET /v1/account から読む（ブラウザー版は GET /session の値を使う）。ホストの session は
    // 表示名を持たない（持たせると、デスクトップ版のアカウントの丸とメニューの表示まで変わる）。読めなくても一覧は出し、頭文字はメールになる
    const [tenants, profile] = await Promise.all([listTenants(), request('GET', '/v1/account').catch(() => undefined)]);
    const current = currentTenant(uid, tenants, selection?.get(uid));
    if (!current) throw new WorkspaceRelayError('FORBIDDEN', 'Plus workspace unavailable');
    const status = await session.status({ refresh: false });
    const displayName = profile?.uid === uid ? validDisplayName(profile.displayName) : undefined;
    return { ...workspaceList({ uid, email: status?.email, displayName, tenants, current: current.id }), ...lastOf(current) };
  }

  /** 選びを保管して、その所へ切り替える。切り替えられなければ元に戻して誤りを返す */
  async function selectWorkspace({ id }) {
    requireValue(typeof id === 'string' && id, 'Invalid workspace');
    const mine = switchSeq += 1;
    try { return await switchTo(id, mine); }
    catch (error) {
      // 最後の切り替えが失敗したら、知らせていない選び（先の切り替えが書いたものを含む）を、その前の選びへ戻す。
      // 後の切り替えが進んでいるなら、その切り替えに任せる（古い答えで戻さない）
      if (mine === switchSeq && rollback) {
        const { uid, id: before, kind } = rollback;
        rollback = null;
        selection?.set(uid, before, kind);
      }
      throw error;
    }
  }

  async function switchTo(id, mine) {
    const uid = await signedInUid();
    const tenants = await listTenants();
    const tenant = tenants.find(item => item.id === id);
    if (!tenant) throw new WorkspaceRelayError('NOT_FOUND', 'Workspace not found');
    // 後の切り替えに追い越されていたら、選びも範囲も変えない（答えの順が入れ替わっても、最後の切り替えだけが効く）。答えは今までどおり返す
    if (mine !== switchSeq) return { key: workspaceKey(uid, id), current: id, switchId: mine, ...lastOf(tenant) };
    const previous = selection?.get(uid);
    const previousTenant = previous ? tenants.find(item => item.id === previous) : undefined;
    rollback ??= { uid, id: previous, kind: previousTenant ? tenantKind(previousTenant) : undefined };
    selection?.set(uid, id, tenantKind(tenant));
    await loadScope();
    // 選びが済んだ所を、後の切り替えに追い越されていないときだけ知らせる（答え自体は今までどおり返す）
    if (mine === switchSeq) rollback = null;
    if (mine === switchSeq) onSwitch?.({ tenantId: tenant.id, kind: tenantKind(tenant), lastSessionId: lastConversation?.(conversationWorkspaceOfTenant(tenant)) ?? null, switchId: mine });
    return { key: workspaceKey(uid, id), current: id, switchId: mine, ...lastOf(tenant) };
  }

  /**
   * 新しいワークスペースを Plus に作り、そこへ切り替える。名前の決まり（長さ・使えない文字）と、作れるか（Plus の契約）は Plus が見る。
   * 1 つのワークスペースに結び付いた画面（fixed）からは作らない
   */
  async function createWorkspace({ name }) {
    if (fixed) throw new WorkspaceRelayError('FORBIDDEN', 'Workspace is fixed');
    const trimmed = typeof name === 'string' ? name.trim() : '';
    requireValue(trimmed, 'Invalid workspace name');
    await signedInUid();
    const { id } = await request('POST', '/v1/tenants', { body: { name: trimmed } });
    requireValue(typeof id === 'string' && id, 'Invalid workspace');
    return selectWorkspace({ id });
  }

  /**
   * 画面の入口の出し分けの印。読むだけのワークスペース（ゲスト）は、ページ・データベースを作る・消す・動かす入口を出さない。
   */
  async function capabilities() {
    try {
      const { tenant } = await loadWorkspace();
      return capabilitiesFor(tenant);
    } catch (error) {
      if (fixed) throw error;
      return pagesCapabilities;
    }
  }

  const post = (path, body, signal) => request('POST', path, { body, signal });
  // ブラウザー版の読み手・書き手が呼ぶ口（web/transport.mjs の createPlusBrowserTransport と同じ名前・同じ形）
  const app = {
    deletedLinks: deletedPageLinks(dataDir),
    loadScope: async () => ({ scope: await loadScope() }),
    async workspaceRequest(operation, input, { signal } = {}) {
      const scope = await loadScope();
      return post('/v1/workspace-data-v2/' + operation, { ...input, version: 1, scope }, signal);
    },
    async syncRequest(operation, body, { signal } = {}) {
      await signedInUid();
      return post('/v1/workspace-page-sync/' + operation, body, signal);
    },
    // 添付ファイル。Plus の添付は共有の添付の口（ページごと・100 MB まで・1 ファイルの上限は使用量の枠）
    sharingRequest(method, path, body, { signal } = {}) {
      return request(method, '/v1' + path, { body, signal });
    },
    async attachmentRequest(pageId, body, { signal } = {}) {
      const { tenantId, workspaceId } = await loadScope();
      return post(`/v1/tenants/${encodeURIComponent(tenantId)}/workspaces/${encodeURIComponent(workspaceId)}`
        + `/pages/${encodeURIComponent(pageId)}/sharing/attachments`, body, signal);
    },
    // データベースの変更の知らせに使う接続券（Plus の POST .../databases/{id}/connection-ticket）
    async databaseTicket(databaseId, { signal } = {}) {
      const { tenantId, workspaceId } = await loadScope();
      return post(`/v1/tenants/${encodeURIComponent(tenantId)}/workspaces/${encodeURIComponent(workspaceId)}`
        + `/databases/${encodeURIComponent(databaseId)}/connection-ticket`, {}, signal);
    },
    // ストレージ（保存容量）。今の範囲の tenant の /storage/usage（読む）だけ
    async storageRequest(method, name, body, { signal } = {}) {
      const { tenantId } = await loadScope();
      return request(method, storagePath('/v1', tenantId, name), { body, signal });
    },
  };
  const reader = createPlusWorkspaceReader(app);
  const read = (operation, input) => reader.requestWorkspace(operation, input);
  const identity = async () => {
    const status = await session.status({ refresh: false });
    return status?.signedIn && status.uid && status.email ? { uid: status.uid, email: status.email } : undefined;
  };
  const writes = createPlusWorkspaceOperations({ app, read, identity });
  const storage = createPlusStorageOperations({ app });

  // 共同編集: 画面が手元に持つページの複製（core/plus/live-page.mjs）の同期を、ホストのログインで Plus へ中継する
  /** @param {{ action?: unknown, body?: unknown }} input */
  async function pageSync({ action, body }) {
    requireValue((action === 'authorize' || action === 'exchange') && body && typeof body === 'object' && !Array.isArray(body),
      'Invalid page sync request');
    try { return await app.syncRequest(action, body); }
    catch (error) {
      // 券の期限切れは、画面の同期が券を取り直して送り直す（ログインの切れとは分ける）
      if (error instanceof PlusError && error.code === 'TICKET_EXPIRED') throw new WorkspaceRelayError('TICKET_EXPIRED', 'Page sync ticket expired');
      throw error;
    }
  }
  const pageSyncScope = async () => ({ scope: await loadScope() });
  const subscribeCollab = connectCollab ? collabSubscriber({ request: (action, body) => app.syncRequest(action, body), connect: connectCollab }) : undefined;
  const subscribeDatabase = connectCollab ? databaseSubscriber({ ticket: databaseId => app.databaseTicket(databaseId), connect: connectCollab }) : undefined;

  const operations = {
    capabilities, workspaces, selectWorkspace, createWorkspace, pageSync, pageSyncScope,
    // 読む（ブラウザー版と同じ読み手）
    getPage: input => read('getPage', input),
    getAttachment: input => read('getAttachment', input), search: input => read('search', input),
    getDatabase: input => read('getDatabase', input), getView: input => read('getView', input),
    listPeople: input => read('listPeople', input), listTrash: input => read('listTrash', input),
    resolveView: input => read('resolveView', input), getRow: input => read('getRow', input),
    // 数式の確認（式の文字列を Plus が列の名前で解析する。手元のストアの parseFormula と同じ答え）
    parseFormula: input => read('parseFormula', input),
    // 書く（と、書く操作と同じ組み立ての読み。ブラウザー版と同じ組み立て）
    ...writes,
    // ストレージの使用量（ブラウザー版と同じ組み立て。添付を消す・戻す口は、上の書く操作の deleteAttachment・restoreAttachment）
    ...storage,
  };
  for (const name of unsupportedOperations) {
    operations[name] = () => { throw new WorkspaceRelayError('UNSUPPORTED', name + ' is not available with Pleiad Plus pages yet'); };
  }

  return {
    /** 今のワークスペースが本人の個人か */
    personal: async () => isPersonalKind(tenantKind((await loadWorkspace()).tenant)),
    /** 画面の POST /workspace-data/<operation> の本体。誤りは {code, status, quota} の形にして投げる */
    async run(operation, input) {
      try {
        // Plus へ出ていく前に（ノートテイカーの声の特徴のファイルを、この PC の整理が消さないようにする。失敗したら書かない）。
        // 読むだけの操作にも通す（書く操作の一覧を別に持つと、足した操作が漏れる。読む操作の入力は id だけで軽い）
        if (onWrite) await onWrite(operation, input);
        return await operations[operation](input);
      }
      catch (error) {
        const relayed = relayErrorOf(error);
        if (relayed.code === 'UNAVAILABLE') onUnreachable?.();
        throw relayed;
      }
    },
    /**
     * GET /workspace-data/pageEvents の本体: 今のワークスペースのページの、collab の知らせを聞く。止める関数を返す。
     * connectCollab が無い（試験の器など）ときは無い
     */
    ...(subscribeCollab ? {
      async subscribe({ pageId, generation }, handlers) {
        const scope = await loadScope();
        return subscribeCollab({ ...scope, pageId, generation }, handlers);
      },
      /** GET /workspace-data/databaseEvents の本体: 今のワークスペースのデータベースの変更の知らせを聞く。止める関数を返す */
      async subscribeDatabase(databaseId, onNotice) {
        const scope = await loadScope();
        return subscribeDatabase({ ...scope, databaseId }, onNotice);
      },
    } : {}),
  };
}
