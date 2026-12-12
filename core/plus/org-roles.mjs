// 組織ワークスペースでの人の役割（Plus の名簿の members[]{uid, role}）を引く。
// 作成は組織の member も、既存の bot の設定・削除は owner・admin だけに許す関所（core/ops/workspace-scope.mjs の isBotManageOp）が使う
// （docs/specs/remote-relay.md「共有ホストの受け入れと、外されたときの受け口」）。名簿の読み方はホストの種類で 2 つ（orgRosterReader で選ぶ）:
//   - PC: ホストのオーナーのサインインで GET /v1/tenants/{id}/directory（Plus はホストの読み取りとして通す）
//   - 組織のクラウドのホスト: 人のサインインが無いので、ホストの起動時の資格情報（PLEIAD_CLOUD_RUNTIME_TOKEN）で
//     POST /v1/cloud-runtime/directory。読めるのはホスト自身の組織だけで、ほかの組織は Plus を呼ばずに null
//
// 名簿は組織ごとに ORG_ROLE_TTL_MS のあいだ覚える（役割を上げ下げした後、長くても 1 分で効く）。
// 読めない（サインアウト・資格情報の失効や世代違いの 401・ほかの組織の 403・ネットの失敗などの Plus の断り）ときは
// null（役割が分からない）を返し、呼ぶ側が断る（安全側）。
// 読めなかった結果は覚えない（次の呼び出しで読み直す）。同じ組織を同時に引くときは 1 回の読みを分け合う

/** 名簿を覚える時間 */
export const ORG_ROLE_TTL_MS = 60_000;

/** bot の作成・設定・削除ができる組織の役割 */
export const BOT_MANAGER_ROLES = Object.freeze(['owner', 'admin']);

const TENANT_ID = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * 名簿の読み手を選ぶ（分岐はここだけ）。クラウドのホストの身元（PLEIAD_CLOUD_*）があればホストの資格情報で、無ければオーナーのサインインで読む。
 * 身元は呼ぶたびに runtime から読む（世代が変わって資格情報が替わったら、次の読みから新しいもので呼ぶ）。
 * @param {{ tenantId?: string, cloudHostId?: string, generation?: number, token?: string }} runtime core/server.mjs の cloudRuntime
 * @param {(method: string, path: string, opts?: object) => Promise<any>} request Plus の API を呼ぶ（plusSession.client.request）
 * @returns {(tenantId: string) => Promise<any>} 名簿（{ members }）を返す。読めないときは投げる
 */
export function orgRosterReader(runtime, request) {
  if (!runtime?.token && !runtime?.tenantId) {
    return tenantId => request('GET', `/v1/tenants/${encodeURIComponent(tenantId)}/directory`);
  }
  return async tenantId => {
    const { tenantId: own, cloudHostId, generation, token } = runtime;
    if (typeof own !== 'string' || own.toLowerCase() !== tenantId.toLowerCase()) throw new Error('not this cloud host workspace');
    if (typeof cloudHostId !== 'string' || !cloudHostId || !Number.isSafeInteger(generation) || generation < 1
      || typeof token !== 'string' || !token) throw new Error('Missing Plus cloud runtime configuration');
    // 呼び方は core/remote/task-links.mjs・core/plus/model-connection.mjs の /v1/cloud-runtime/* と同じ（人のサインインは付けない）
    const body = await request('POST', '/v1/cloud-runtime/directory', {
      auth: false, redirect: 'error', headers: { authorization: 'Bearer ' + token },
      body: { tenantId: own, cloudHostId, generation },
    });
    if (String(body?.tenantId ?? '').toLowerCase() !== own.toLowerCase()) throw new Error('roster of another workspace');
    return body;
  };
}

/**
 * @param {object} o
 * @param {(tenantId: string) => Promise<any>} o.readRoster 組織の名簿を読む（orgRosterReader）。読めないときは投げる
 * @param {number} [o.ttlMs]
 * @param {() => number} [o.now]
 */
export function createOrgRoles({ readRoster, ttlMs = ORG_ROLE_TTL_MS, now = Date.now }) {
  /** 組織の id（小文字）→ { at, roles: Map<uid, role> } か、読んでいる途中の { pending } */
  const cache = new Map();

  function roster(tenantId) {
    const key = tenantId.toLowerCase();
    const hit = cache.get(key);
    if (hit?.pending) return hit.pending;
    if (hit && now() - hit.at < ttlMs) return Promise.resolve(hit.roles);
    const pending = (async () => {
      try {
        const body = await readRoster(key);
        const roles = new Map();
        for (const m of Array.isArray(body?.members) ? body.members : []) {
          if (m && typeof m.uid === 'string' && m.uid && typeof m.role === 'string') roles.set(m.uid, m.role);
        }
        if (cache.get(key)?.pending === pending) cache.set(key, { at: now(), roles });
        return roles;
      } catch {
        if (cache.get(key)?.pending === pending) cache.delete(key);
        return null;
      }
    })();
    cache.set(key, { pending });
    return pending;
  }

  return {
    /** その組織での役割（'owner'・'admin'・'member'。名簿に居ない・読めないときは null） */
    async roleOf(tenantId, uid) {
      if (typeof tenantId !== 'string' || !TENANT_ID.test(tenantId) || typeof uid !== 'string' || !uid) return null;
      const roles = await roster(tenantId);
      return roles?.get(uid) ?? null;
    },
    /** bot の作成・設定・削除ができるか（owner・admin だけ。分からなければ false） */
    async canManageBots(tenantId, uid) {
      return BOT_MANAGER_ROLES.includes(await this.roleOf(tenantId, uid));
    },
    /** 覚えた名簿を捨てる（サインアウト・アカウントの切り替え） */
    clear() { cache.clear(); },
  };
}
