// 共有のホストを使う人の「使った人の証」（actor proof）の覚え。
// 証は、メンバーのブラウザーが Plus からブラウザーの券と一緒に受け取り、つなぐときの hello（plus.actorProof）でホストへ渡す。
// ホストは受け入れの券と同じ鍵で確かめ（core/remote/plus-link.mjs）、ここに (ワークスペース, uid) ごとに覚える。
// そのメンバーのターンのモデルの券を取るとき（core/plus/model-connection.mjs）に Plus へ付けて、使った人として数えてもらう。
// 証が決めるのは使用量を誰に付けるか・誰が払うかだけで、ホストのできることは変えない。
// 覚えはメモリだけ（再起動で消える。メンバーがつなぎ直すと新しい証が届く）。証の値はログにも状態にも出さない。
const MARGIN_MS = 60_000;   // 期限の 1 分前からは使わない（Plus へ届く前に切れないように）

/**
 * @param {object} [o]
 * @param {() => number} [o.now]
 * @param {number} [o.max]  覚える人の数の上限（越えたら期限の近いものから捨てる）
 */
export function createActorProofStore({ now = Date.now, max = 256 } = {}) {
  const rows = new Map();   // `${tenantId 小文字}\n${uid}` → { token, expMs }
  const keyOf = (tenantId, uid) => `${String(tenantId).toLowerCase()}\n${uid}`;
  const live = row => row && row.expMs - now() > MARGIN_MS;
  return {
    /** 確かめ済みの証を覚える。同じ人の、期限の遅いほうを残す */
    put({ tenantId, uid, token, exp }) {
      if (typeof tenantId !== 'string' || !tenantId || typeof uid !== 'string' || !uid || typeof token !== 'string' || !Number.isFinite(exp)) return;
      const key = keyOf(tenantId, uid);
      const expMs = exp * 1000;
      const held = rows.get(key);
      if (held && held.expMs >= expMs) return;
      rows.delete(key);
      if (rows.size >= max) {
        for (const [k, row] of rows) if (!live(row)) rows.delete(k);
        while (rows.size >= max) {
          let oldest = null;
          for (const [k, row] of rows) if (!oldest || row.expMs < oldest[1].expMs) oldest = [k, row];
          rows.delete(oldest[0]);
        }
      }
      rows.set(key, { token, expMs });
    },
    /** その人の今使える証。無い・期限が近いときは null（Plus は actor_proof_required で断る） */
    get(tenantId, uid) {
      if (typeof tenantId !== 'string' || typeof uid !== 'string') return null;
      const key = keyOf(tenantId, uid);
      const row = rows.get(key);
      if (live(row)) return row.token;
      if (row) rows.delete(key);
      return null;
    },
    /** すべて捨てる（ホストのアカウントが変わったとき） */
    clear() { rows.clear(); },
    size: () => rows.size,
  };
}
