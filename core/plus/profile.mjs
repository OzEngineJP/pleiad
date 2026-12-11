// Pleiad Plus のアカウントの表示名（デスクトップ）。画面は WS のコマンド plusProfileSet で変え、空にすると初期値（Google のアカウント名、
// 無ければメールの @ より前）に戻す。Plus の PATCH /v1/account/profile に送り、返った名前を session に覚えさせる（読み直さない）。
import { PlusError } from './client.mjs';
import { validDisplayName } from '../../web/plus-profile.mjs';

/**
 * @param {{ session: ReturnType<import('./session.mjs').createPlusSession> }} o
 */
export function createPlusProfile({ session }) {
  return {
    /**
     * 表示名を変える。displayName が null か空白だけなら初期値に戻す。返すのは Plus が決めた今の名前。
     * @param {{ displayName?: unknown }} [args]
     * @returns {Promise<{ displayName: string | null }>}
     */
    async setName({ displayName } = {}) {
      const reset = displayName === null || (typeof displayName === 'string' && !displayName.trim());
      const name = reset ? null : validDisplayName(displayName);
      if (!reset && !name) throw new PlusError({ status: 400, code: 'bad_request', message: 'displayName' });
      const status = session.snapshot?.() ?? null;
      const uid = status?.signedIn ? status.uid : null;
      if (!uid) throw new PlusError({ status: 401, code: 'unauthenticated', message: 'Pleiad Plus is signed out' });
      const result = await session.client.request('PATCH', '/v1/account/profile', { body: { displayName: name }, expectedUid: uid });
      const saved = validDisplayName(result?.displayName) ?? null;
      session.noteProfile(uid, saved);
      return { displayName: saved };
    },
  };
}
