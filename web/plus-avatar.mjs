// Pleiad Plus のアカウントのプロフィール画像。送る前の形（256×256 の WebP、だめなら JPEG、100 KB まで）と、
// デスクトップ版・ブラウザー版それぞれの送り先（AvatarActions。web/ui/frame/types.ts）をここに集める。
// 画像は端末で切り抜いて縮め、EXIF などの付属の情報は canvas に描き直すことで落とす。Plus は形と大きさだけを見る。

/** Plus と同じ上限（pleiad-plus の services/api/src/avatar.mjs、core/plus/avatar.mjs） */
export const AVATAR_MAX_BYTES = 100 * 1024;
/** 書き出す画像の一辺 */
export const AVATAR_SIZE = 256;
/** 切り抜きの拡大の幅（モックの「画像の位置を合わせる」のつまみ） */
export const AVATAR_ZOOM = Object.freeze({ min: 1, max: 2.5, step: 0.01, initial: 1.25 });
/** ずらせる幅（切り抜きの枠の一辺に対する割合。上下左右それぞれ） */
export const AVATAR_PAN_LIMIT = 0.4;
/** 枠の中の丸の内側への寄せ（枠の一辺に対する割合。丸の直径は 1 - 2 × これ）。書き出すのは丸に外接する正方形 */
export const AVATAR_MASK_INSET = 0.08;

/** 画面に出す失敗の種類。文言は ui.json の app.frame.avatar.errors.<code> */
export class AvatarError extends Error {
  /** @param {'image' | 'tooLarge' | 'noGooglePhoto' | 'busy' | 'unavailable' | 'failed'} code */
  constructor(code, message = code) {
    super(message);
    this.name = 'AvatarError';
    this.code = code;
  }
}

/** 版として使える値（正の整数）だけを返す。null は「画像なし」、undefined は「この Plus は画像を持たない」 */
export function avatarVersionOf(value) {
  if (value === null) return null;
  return Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

/** HTTP の状態から、画面の失敗の種類を決める（画像の口の 409 は「Google の写真が無い・読めない」だけ） */
export function avatarFailure(status) {
  if (status === 413) return new AvatarError('tooLarge');
  if (status === 400) return new AvatarError('image');
  if (status === 409) return new AvatarError('noGooglePhoto');
  if (status === 429) return new AvatarError('busy');
  if (status === 503) return new AvatarError('unavailable');
  return new AvatarError('failed');
}

/** 丸の直径（枠の一辺に対する割合） */
const MASK_SIDE = 1 - 2 * AVATAR_MASK_INSET;

/** 拡大の値を、つまみの幅の中に収める */
export function clampZoom(value) {
  return Math.max(AVATAR_ZOOM.min, Math.min(AVATAR_ZOOM.max, Number.isFinite(value) ? value : AVATAR_ZOOM.initial));
}

/**
 * 切り抜きの位置を、ずらせる幅の中に収める（x・y は枠の一辺に対する割合）。
 * image と zoom を渡すと、丸の中が画像の外にならない幅にも収める（短い辺の向きは、拡大しないとほとんど動かない）。
 * @param {{ x: number, y: number }} pan
 * @param {{ width: number, height: number }} [image]
 * @param {number} [zoom]
 */
export function clampPan({ x, y }, image, zoom) {
  const limitOf = length => {
    if (!image) return AVATAR_PAN_LIMIT;
    const short = Math.min(image.width, image.height);
    return Math.min(AVATAR_PAN_LIMIT, Math.max(0, clampZoom(zoom) * length / (2 * short) - MASK_SIDE / 2));
  };
  const limit = (value, max) => Math.max(-max, Math.min(max, Number.isFinite(value) ? value : 0));
  return { x: limit(x, limitOf(image?.width)), y: limit(y, limitOf(image?.height)) };
}

/**
 * 枠に描く絵の位置と大きさ（枠の画素）。短い辺を枠いっぱいにした絵を zoom 倍にし、枠の一辺の (x, y) 割合だけずらす。
 * @param {{ width: number, height: number }} image
 * @param {{ zoom: number, x: number, y: number }} view
 * @param {number} frame  枠の一辺（画素）
 */
export function previewRect(image, view, frame) {
  const zoom = clampZoom(view.zoom);
  const pan = clampPan(view, image, zoom);
  const scale = frame / Math.min(image.width, image.height) * zoom;
  const width = image.width * scale;
  const height = image.height * scale;
  return { dx: frame / 2 + pan.x * frame - width / 2, dy: frame / 2 + pan.y * frame - height / 2, width, height };
}

/**
 * 画像の中から切り抜く正方形（元の画像の画素）。previewRect で描いた絵のうち、枠の中の丸に外接する正方形の所。
 * 画面で見えている丸の中と、書き出す画像が一致する。画像の外は切らないよう端で止める。
 * @param {{ width: number, height: number }} image
 * @param {{ zoom: number, x: number, y: number }} view
 */
export function cropRect(image, view) {
  const zoom = clampZoom(view.zoom);
  const pan = clampPan(view, image, zoom);
  const short = Math.min(image.width, image.height);
  const side = Math.min(short, MASK_SIDE * short / zoom);
  const center = (length, offset) => length / 2 - offset * short / zoom;
  const start = (length, offset) => Math.max(0, Math.min(length - side, center(length, offset) - side / 2));
  return { sx: start(image.width, pan.x), sy: start(image.height, pan.y), side };
}

/**
 * 切り抜いた画像を 256×256 にして書き出す。WebP（品質を下げながら 100 KB に収める）、書けない環境は JPEG。
 * @param {CanvasImageSource & { width: number, height: number }} image  createImageBitmap の結果など
 * @param {{ zoom: number, x: number, y: number }} view
 * @returns {Promise<Blob>}
 */
export async function encodeAvatar(image, view) {
  const canvas = new OffscreenCanvas(AVATAR_SIZE, AVATAR_SIZE);
  const context = canvas.getContext('2d');
  if (!context) throw new AvatarError('image');
  const { sx, sy, side } = cropRect(image, view);
  context.imageSmoothingQuality = 'high';
  context.drawImage(image, sx, sy, side, side, 0, 0, AVATAR_SIZE, AVATAR_SIZE);
  for (const type of ['image/webp', 'image/jpeg']) {
    for (const quality of [0.9, 0.8, 0.7, 0.6]) {
      const blob = await canvas.convertToBlob({ type, quality }).catch(() => null);
      // WebP を書けない環境は PNG を返すので、型を確かめて次（JPEG）へ
      if (!blob || blob.type !== type) break;
      if (blob.size <= AVATAR_MAX_BYTES) return blob;
    }
  }
  throw new AvatarError('tooLarge');
}

/** Blob を base64 の文字列にする（デスクトップ版の WS で送る） */
export async function blobBase64(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/**
 * デスクトップ版の口。core の WS（plusAvatarSet・plusAvatarGoogle・plusAvatarDelete）で変え、core の /plus-avatar/ から読む。
 * @param {(command: string, args?: object) => Promise<any>} request  WS の要求（失敗は投げる。e.code・e.status があれば使う）
 * @param {(avatarVersion: number | null) => void} changed  変えたあと（状態の出来事を待たずに表示を変える）
 */
export function desktopAvatarActions(request, changed) {
  const call = async (command, args) => {
    let result;
    try { result = await request(command, args); }
    catch (error) { throw avatarFailure(error?.status ?? statusOfCode(error?.code)); }
    changed(avatarVersionOf(result?.avatarVersion) ?? null);
  };
  return {
    url: (uid, version) => `/plus-avatar/${encodeURIComponent(uid)}?v=${version}`,
    set: async image => call('plusAvatarSet', { image: await blobBase64(image) }),
    google: () => call('plusAvatarGoogle'),
    remove: () => call('plusAvatarDelete'),
  };
}

/** WS の誤りは HTTP の状態を持たないので、Plus の誤りの code（services/api/src/errors.mjs）から戻す */
function statusOfCode(code) {
  return { bad_request: 400, too_large: 413, conflict: 409, rate_limited: 429, unavailable: 503 }[code];
}

/**
 * スマホのアプリの中（plyRemote.account.avatar）の口。殻が Plus を呼び、結果を { avatarVersion } か { status }（Plus の
 * HTTP の状態。届かないときは 0）で返す。画像は殻が読んで data: の URL（{ src }）で渡すので、url は読み終えた版だけを返す
 * （読み終えるまでは空。顔は名前の 1 字のまま）。読むのは load。
 * @param {{ image: (version: number) => Promise<any>, set: (image: string) => Promise<any>, google: () => Promise<any>, remove: () => Promise<any> }} bridge
 * @param {(avatarVersion: number | null) => void} changed  変えたあと（殻の状態の知らせを待たずに表示を変える）
 */
export function mobileAvatarActions(bridge, changed) {
  /** uid:版 → data: の URL */
  const images = new Map();
  const call = async run => {
    let result;
    try { result = await run(); } catch { throw new AvatarError('failed'); }
    // 殻の返事が来ない（時間切れの null）・形が違うときも失敗
    if (!result || typeof result !== 'object' || typeof result.status === 'number' || !('avatarVersion' in result)) {
      throw avatarFailure(result?.status);
    }
    changed(avatarVersionOf(result.avatarVersion) ?? null);
  };
  return {
    url: (uid, version) => images.get(`${uid}:${version}`) ?? '',
    /** uid の version の画像を読んで data: の URL を返す（読めなければ undefined。顔は 1 字のまま） */
    load: async (uid, version) => {
      const key = `${uid}:${version}`;
      if (images.has(key)) return images.get(key);
      const result = await Promise.resolve().then(() => bridge.image(version)).catch(() => null);
      const src = typeof result?.src === 'string' && /^data:image\/(webp|jpeg|png);base64,/.test(result.src) ? result.src : undefined;
      if (src) images.set(key, src);
      return src;
    },
    set: async image => {
      const base64 = await blobBase64(image);
      return call(() => bridge.set(base64));
    },
    google: () => call(() => bridge.google()),
    remove: () => call(() => bridge.remove()),
  };
}

/**
 * ブラウザー版（Plus が配る画面）の口。同じオリジンの /session/account/avatar を CSRF の札付きで呼び、/session/avatars/ から読む。
 * @param {{ loadSession: () => Promise<{ account: { csrf: string } }> }} plusBrowser
 * @param {{ fetch?: typeof fetch, changed: (avatarVersion: number | null) => void }} options
 */
export function browserAvatarActions(plusBrowser, { fetch: send = globalThis.fetch.bind(globalThis), changed }) {
  const call = async (method, path, body) => {
    const { account } = await plusBrowser.loadSession();
    let response;
    try {
      response = await send(path, {
        method, body, credentials: 'same-origin', cache: 'no-store', redirect: 'error',
        headers: { 'X-CSRF-Token': account.csrf, ...(body && { 'Content-Type': 'application/octet-stream' }) },
      });
    } catch {
      throw new AvatarError('failed');
    }
    const json = await response.json().catch(() => null);
    if (!response.ok) throw avatarFailure(response.status);
    const version = avatarVersionOf(json?.avatarVersion) ?? null;
    // loadSession() の結果を書き換えておく（同じ物を読む設定の本文・次の読み込みも新しい版になる）
    account.avatarVersion = version;
    changed(version);
  };
  return {
    url: (uid, version) => `/session/avatars/${encodeURIComponent(uid)}?v=${version}`,
    set: image => call('PUT', '/session/account/avatar', image),
    google: () => call('POST', '/session/account/avatar/google'),
    remove: () => call('DELETE', '/session/account/avatar'),
  };
}
