// 共有のホストを使う人の「使った人の証」（actor proof）の台帳。
// 証は、メンバーのブラウザーが Plus からブラウザーの券と一緒に受け取り、つなぐときの hello（plus.actorProof）と、
// つないだままの取り直し（core/remote/actor-proof-link.mjs）でホストへ渡す。ホストは受け入れの券と同じ鍵で確かめ
// （core/remote/plus-link.mjs）、ここに覚えて札（ref）を返す。札はその接続の「今の証」として持ち、メンバーが投稿・送信した時点で
// ターンの使った人（actor の actorProofRef）に結び付ける。続き（送信待ち・子の完了で起きる依頼元のターンなど）も同じ札を引き継ぐ。
// モデルの券を取るとき（core/plus/model-connection.mjs）は、その札から証を引いて Plus へ付ける。札の持ち主（uid・ワークスペース）と
// 使った人が違う・期限が近い・札が無い（再起動で台帳が消えた）ときは null で、ターンは持ち主にも組織にも回さず止まる。
// 証が決めるのは使用量を誰に付けるか・誰が払うかだけで、ホストのできることは変えない。
// 台帳はメモリだけ。札は乱数で、証の中身を含まない（記録に残るのは札だけ）。証の値も札もログに出さない。
import { createHash, randomBytes } from 'node:crypto';

const MARGIN_MS = 60_000;   // 期限の 1 分前からは使わない（Plus へ届く前に切れないように）
const REF = /^ap_[A-Za-z0-9_-]{22}$/;

/** 札の形か（args の検査に使う。中身は見ない） */
export const isActorProofRef = (ref) => typeof ref === 'string' && REF.test(ref);

/** 証が無い・切れているため Plus がモデルの券を断った code（ターンを止め、スレッドに短い知らせを出す） */
export const ACTOR_PROOF_STOP_CODES = new Set(['actor_proof_required', 'actor_proof_invalid']);

/**
 * @param {object} [o]
 * @param {() => number} [o.now]
 * @param {number} [o.max]  覚える証の数の上限（越えたら切れたものを捨て、それでも多ければ期限の近いものから捨てる）
 */
export function createActorProofStore({ now = Date.now, max = 1024 } = {}) {
  const rows = new Map();     // 札 → { tenant 小文字, uid, token, expMs, digest }
  const byToken = new Map();  // 証の sha256 → 札（同じ証をもう一度受けたら同じ札を返す）
  const live = row => row && row.expMs - now() > MARGIN_MS;
  const drop = (ref) => { const row = rows.get(ref); if (row) { byToken.delete(row.digest); rows.delete(ref); } };
  return {
    /**
     * 確かめ済みの証を覚えて札を返す。形がおかしい・切れているときは null
     * @param {{ tenantId: string, uid: string, token: string, exp: number }} proof exp は秒
     */
    put({ tenantId, uid, token, exp } = {}) {
      if (typeof tenantId !== 'string' || !tenantId || typeof uid !== 'string' || !uid || typeof token !== 'string' || !token || !Number.isFinite(exp)) return null;
      const row = { tenant: tenantId.toLowerCase(), uid, token, expMs: exp * 1000, digest: createHash('sha256').update(token).digest('base64url') };
      if (!live(row)) return null;
      const known = byToken.get(row.digest);
      if (known && rows.has(known)) return known;
      if (rows.size >= max) {
        for (const [ref, held] of rows) if (!live(held)) drop(ref);
        while (rows.size >= max) {
          let oldest = null;
          for (const [ref, held] of rows) if (!oldest || held.expMs < oldest[1].expMs) oldest = [ref, held];
          drop(oldest[0]);
        }
      }
      const ref = `ap_${randomBytes(16).toString('base64url')}`;
      rows.set(ref, row);
      byToken.set(row.digest, ref);
      return ref;
    },
    /**
     * 札の証。札の持ち主が使った人（ワークスペース・uid）と同じで、期限まで 1 分より長いときだけ返す。ほかは null
     * （Plus は actor_proof_required で断る。持ち主の分にも組織の分にも回さない）
     */
    resolve(ref, { tenantId, uid } = {}) {
      if (!isActorProofRef(ref) || typeof tenantId !== 'string' || typeof uid !== 'string') return null;
      const row = rows.get(ref);
      if (!row) return null;
      if (!live(row)) { drop(ref); return null; }
      return row.tenant === tenantId.toLowerCase() && row.uid === uid ? row.token : null;
    },
    /** すべて捨てる（ホストのアカウントが変わったとき） */
    clear() { rows.clear(); byToken.clear(); },
    size: () => rows.size,
  };
}
