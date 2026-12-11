// 組織ワークスペースでの人の役割（Plus の名簿 GET /v1/tenants/{id}/directory の role）を引く。
// bot の作成・設定・削除を組織の owner・admin だけにする関所（core/ops/workspace-scope.mjs の isBotManageOp）が使う
// （docs/specs/remote-relay.md「共有ホストの受け入れと、外されたときの受け口」）。名簿はホストのオーナーのサインインで読む（Plus はホストの読み取りとして通す）。
//
// 名簿は組織ごとに ORG_ROLE_TTL_MS のあいだ覚える（役割を上げ下げした後、長くても 1 分で効く）。
// 読めない（サインアウト・ネットの失敗・404 などの Plus の断り）ときは null（役割が分からない）を返し、呼ぶ側が断る（安全側）。
// 読めなかった結果は覚えない（次の呼び出しで読み直す）。同じ組織を同時に引くときは 1 回の読みを分け合う

/** 名簿を覚える時間 */
export const ORG_ROLE_TTL_MS = 60_000;

/** bot の作成・設定・削除ができる組織の役割 */
export const BOT_MANAGER_ROLES = Object.freeze(['owner', 'admin']);

const TENANT_ID = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * @param {object} o
 * @param {(method: string, path: string) => Promise<any>} o.request Plus の API を呼ぶ（plusSession.client.request）
 * @param {number} [o.ttlMs]
 * @param {() => number} [o.now]
 */
export function createOrgRoles({ request, ttlMs = ORG_ROLE_TTL_MS, now = Date.now }) {
  /** 組織の id（小文字）→ { at, roles: Map<uid, role> } か、読んでいる途中の { pending } */
  const cache = new Map();

  function roster(tenantId) {
    const key = tenantId.toLowerCase();
    const hit = cache.get(key);
    if (hit?.pending) return hit.pending;
    if (hit && now() - hit.at < ttlMs) return Promise.resolve(hit.roles);
    const pending = (async () => {
      try {
        const body = await request('GET', `/v1/tenants/${encodeURIComponent(key)}/directory`);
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
