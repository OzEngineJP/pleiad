// Pleiad Plus のアカウントのプロフィール画像（デスクトップ）。画面は WS のコマンドで変え・消し、画像は core の HTTP の口から読む。
// 画像は画面が切り抜いて 256×256 の WebP（だめなら JPEG）にしたものを、そのまま Plus へ送る（ここでは形と大きさだけ見る）。
// 読むときは Plus の GET /v1/avatars/{uid}?v= を ID トークン付きで取り、同じ版のあいだは画面に覚えさせる（private）。
import { PlusError } from './client.mjs';

/** Plus と同じ上限（services/api/src/avatar.mjs の AVATAR_MAX_BYTES） */
export const AVATAR_MAX_BYTES = 100 * 1024;

const UID = /^[A-Za-z0-9_-]{1,128}$/;

/** 先頭のバイトから形を決める（WebP・JPEG・PNG のほかは null） */
export function avatarType(bytes) {
  if (!bytes || bytes.length < 12) return null;
  if (bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  return null;
}

/** 画面が base64 で送ってきた画像を、送れる形か確かめてバイト列にする。だめなら PlusError(bad_request) */
export function avatarBytes(base64) {
  if (typeof base64 !== 'string' || base64.length > Math.ceil(AVATAR_MAX_BYTES / 3) * 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(base64)) {
    throw new PlusError({ status: 400, code: 'bad_request', message: 'avatar' });
  }
  const bytes = Buffer.from(base64, 'base64');
  if (bytes.length === 0 || bytes.length > AVATAR_MAX_BYTES || !avatarType(bytes)) {
    throw new PlusError({ status: 400, code: 'bad_request', message: 'avatar' });
  }
  return bytes;
}

/**
 * @param {{ session: ReturnType<import('./session.mjs').createPlusSession> }} o
 */
export function createPlusAvatar({ session }) {
  const signedInUid = () => {
    const status = session.snapshot?.() ?? null;
    const uid = status?.signedIn ? status.uid : null;
    if (!uid) throw new PlusError({ status: 401, code: 'unauthenticated', message: 'Pleiad Plus is signed out' });
    return uid;
  };
  const saved = (uid, result) => {
    const version = Number.isSafeInteger(result?.avatarVersion) && result.avatarVersion > 0 ? result.avatarVersion : null;
    session.noteAvatar(uid, version);
    return { avatarVersion: version };
  };
  return {
    /** 切り抜いた画像（base64）を自分の画像にする。返すのは新しい版 */
    async set({ image } = {}) {
      const bytes = avatarBytes(image);
      const uid = signedInUid();
      return saved(uid, await session.client.request('PUT', '/v1/account/avatar', { raw: bytes, expectedUid: uid }));
    },
    /** ログインに使った Google の写真を 1 度だけ写す */
    async google() {
      const uid = signedInUid();
      return saved(uid, await session.client.request('POST', '/v1/account/avatar/google', { body: {}, expectedUid: uid }));
    },
    async remove() {
      const uid = signedInUid();
      return saved(uid, await session.client.request('DELETE', '/v1/account/avatar', { expectedUid: uid }));
    },
    /**
     * 画像を読む（HTTP の口）。見せられない・無い・ログインしていないときは null。
     * @returns {Promise<{ bytes: Buffer, contentType: string, current: boolean } | null>}
     */
    async read(uid, version) {
      if (!UID.test(uid ?? '') || !(session.snapshot?.()?.signedIn)) return null;
      const v = /^\d{1,16}$/.test(version ?? '') ? version : null;
      try {
        const { bytes, contentType } = await session.client.request('GET', `/v1/avatars/${uid}${v ? `?v=${v}` : ''}`, { binary: true, maxBytes: AVATAR_MAX_BYTES });
        const type = avatarType(bytes);
        if (!type || bytes.length > AVATAR_MAX_BYTES || !contentType.startsWith(type)) return null;
        const account = session.snapshot().account;
        return { bytes, contentType: type, current: Boolean(v) && !(account?.uid === uid && String(account.avatarVersion) !== v) };
      } catch (e) {
        if (e instanceof PlusError) return null;
        throw e;
      }
    },
  };
}

/**
 * core の HTTP の口 /plus-avatar/<uid>?v=<版>。画面の <img> が直に読む。版の付いた応答だけ長く覚えさせる。
 * @returns {Promise<boolean>} この口の要求だったか
 */
export async function serveAvatar(avatar, req, res, url) {
  const uid = /^\/plus-avatar\/([A-Za-z0-9_-]{1,128})$/.exec(url.pathname)?.[1];
  if (!uid) return false;
  const plain = { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' };
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { ...plain, allow: 'GET, HEAD' }); res.end(); return true; }
  const found = await avatar.read(uid, url.searchParams.get('v'));
  if (!found) { res.writeHead(404, plain); res.end('not found'); return true; }
  res.writeHead(200, {
    'content-type': found.contentType, 'content-length': found.bytes.length, 'x-content-type-options': 'nosniff',
    'cache-control': found.current ? 'private, max-age=31536000, immutable' : 'private, no-cache',
    'content-security-policy': "sandbox; default-src 'none'",
  });
  res.end(req.method === 'HEAD' ? undefined : found.bytes);
  return true;
}
