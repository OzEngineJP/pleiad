// 承認・質問のカードに答えられる人（第 2 段 A6。docs/specs/host.md「承認のカードに答えられる人」）。
//
// 答えられるのは、カードを呼んだ人（requesterUid。メンバーが始めたターン）・その組織の owner と admin・ホストのオーナー。
// requesterUid の無いカードは、ホストのオーナーが呼んだもの（オーナー・owner・admin だけが答える）。
// 決めるのはホスト（core/server.mjs の resolvePermission と、接続ごとに配るカードの answerable）。画面の出し分けは見せ方だけ。
//
// 組織の役割と表示名は Plus の名簿（members[]{uid, role, displayName}）から引く。読み方は bot の管理の関所と同じ
// （core/plus/org-roles.mjs の orgRosterReader）: PC はホストのオーナーのサインインで GET /v1/tenants/{id}/directory、
// 組織のクラウドのホストはホストの資格情報で POST /v1/cloud-runtime/directory（自分の組織だけ。表示名は返らないので名前は null）。
// 名簿は組織ごとに ROSTER_TTL_MS のあいだ覚える。読めないときは役割なし（断る側）にし、
// 読めなかった結果は覚えない。同じ組織を同時に引くときは 1 回の読みを分け合う。
// 共有ホストの宣言（SHARED_HOST_DECLARED）が OFF の間は、メンバーの接続が無いので名簿は読まれない（オーナーは名簿を見ずに通す）。

/** 名簿を覚える時間 */
export const ROSTER_TTL_MS = 60_000;

/** 呼んだ人でなくても答えられる組織の役割 */
export const CARD_ANSWER_ROLES = Object.freeze(['owner', 'admin']);

const TENANT_ID = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * カードを呼んだ人（第 2 段 A7）: カードを出した会話、その祖先（委譲の親）の順に、動いているターンを始めた人を見る。
 * bot のターンは、呼んだメンバーの actor でターンの台帳に載る（core/bots/dispatch.mjs → runTurn の sharedTurns.start）。
 * オーナーのターン・actor の無い古いターン・分からなければ null（= オーナーが呼んだもの）
 * @param {Array<string | null | undefined>} sessionIds
 * @param {(sessionId: string) => { uid?: string } | null | undefined} starterOf ターンの台帳の get
 */
export function cardRequesterUid(sessionIds, starterOf) {
  for (const id of sessionIds ?? []) {
    const uid = id ? starterOf(id)?.uid : null;
    if (typeof uid === 'string' && uid) return uid;
  }
  return null;
}

/**
 * 答えられるか。who.owner はホストのオーナーの接続（画面・端末・CLI）。メンバーは who.uid と、要るときだけ roleOf() で役割を引く
 * @param {{ requesterUid?: string | null }} card
 * @param {{ owner: boolean, uid?: string | null }} who
 * @param {() => Promise<string | null>} [roleOf] 答える人のその組織での役割（分からなければ null）
 */
export async function canAnswerCard(card, who, roleOf) {
  if (who?.owner) return true;
  const uid = typeof who?.uid === 'string' ? who.uid : '';
  if (!uid) return false;
  const requester = typeof card?.requesterUid === 'string' ? card.requesterUid : '';
  if (requester && requester === uid) return true;
  const role = roleOf ? await roleOf().catch(() => null) : null;
  return CARD_ANSWER_ROLES.includes(role);
}

/**
 * @param {object} o
 * @param {(tenantId: string) => Promise<any>} o.readRoster 組織の名簿を読む（core/plus/org-roles.mjs の orgRosterReader）。読めないときは投げる
 * @param {number} [o.ttlMs]
 * @param {() => number} [o.now]
 */
export function createCardRoster({ readRoster, ttlMs = ROSTER_TTL_MS, now = Date.now }) {
  /** 組織の id（小文字）→ { at, people: Map<uid, { role, name }> } か、読んでいる途中の { pending } */
  const cache = new Map();

  function roster(tenantId) {
    if (typeof tenantId !== 'string' || !TENANT_ID.test(tenantId)) return Promise.resolve(null);
    const key = tenantId.toLowerCase();
    const hit = cache.get(key);
    if (hit?.pending) return hit.pending;
    if (hit && now() - hit.at < ttlMs) return Promise.resolve(hit.people);
    const pending = (async () => {
      await null;   // 下の pending を読むのは、それが決まった後（readRoster が同期で投げても）
      try {
        const body = await readRoster(key);
        const people = new Map();
        for (const m of Array.isArray(body?.members) ? body.members : []) {
          if (!m || typeof m.uid !== 'string' || !m.uid) continue;
          people.set(m.uid, { role: typeof m.role === 'string' ? m.role : null,
            name: typeof m.displayName === 'string' && m.displayName ? m.displayName.slice(0, 120) : null });
        }
        if (cache.get(key)?.pending === pending) cache.set(key, { at: now(), people });
        return people;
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
      if (typeof uid !== 'string' || !uid) return null;
      return (await roster(tenantId))?.get(uid)?.role ?? null;
    },
    /** その組織での表示名（分からなければ null） */
    async nameOf(tenantId, uid) {
      if (typeof uid !== 'string' || !uid) return null;
      return (await roster(tenantId))?.get(uid)?.name ?? null;
    },
    /**
     * その組織の名簿の全員（{ uid, role, name }。名前の無い人は null。メールは名簿に無いので出ない）。読めないときは null。
     * チャンネルの人の設定と @ の候補が使う（第 2 段 A5）
     */
    async list(tenantId) {
      const people = await roster(tenantId);
      return people ? [...people].map(([uid, p]) => ({ uid, role: p.role, name: p.name })) : null;
    },
    /** 覚えた名簿を捨てる（サインイン・サインアウト） */
    clear() { cache.clear(); },
  };
}
