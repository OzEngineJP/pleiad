// 端末へ配る画面ファイルの取り決め（docs/specs/remote-relay.md）。
// 新しい端末は HTML に個別配信を指定する。旧端末は下記の一括配信を使い、版（key）が変わったときに取り直す。
//
// 形（ビッグエンディアン）:
//   "PLSB" | u32 見出しの長さ | 見出し（UTF-8 の JSON） | 本文を files の順につないだもの
//   見出し: { format: 1, key, files: [{ path: '/index.html', type: 'text/html; charset=utf-8', size }] }
// key は中身から決まる: sha256（各ファイルの `${path}\n${type}\n${size}\n` と本文を files の順につないだもの）の 16 進。
// 受け手は同じ計算で key を確かめる（書きかけ・壊れた保存を使わない）。
//
// 取り方: GET /static-bundle?have=<持っている key>（accept-encoding: gzip）
//   have が今の key と同じ → 304（本文なし）。違う・無い → 200 と束。accept-encoding に gzip があれば content-encoding: gzip で縮める
//   （/bulk/ の大きい返事と同じ決まり。core/bulk-replies.mjs）。応答ヘッダー x-pleiad-bundle-key は今の key
//   この口が無い古いホストは 404 を返す。端末はそのとき今までどおり 1 本ずつホストへ流す
import crypto from 'node:crypto';
import { BUNDLE_FORMAT } from '../../web/remote/browser-wire.mjs';

export { BUNDLE_PATH, BUNDLE_FORMAT, BUNDLE_KEY_HEADER, BUNDLE_MAX_BYTES } from '../../web/remote/browser-wire.mjs';
export const STATIC_FILES_HEADER = 'x-pleiad-static-files';
export const STATIC_FILES_PREFIX = '/_static/';
export const isStaticDocument = pathname => pathname === '/' || pathname === '/index.html';
const MAGIC = Buffer.from('PLSB', 'latin1');
const KEY_RE = /^[0-9a-f]{64}$/;

/** files（{ path, type, body }）の key。 */
export function bundleKey(files) {
  const h = crypto.createHash('sha256');
  for (const f of files) {
    h.update(`${f.path}\n${f.type}\n${f.body.length}\n`);
    h.update(f.body);
  }
  return h.digest('hex');
}

/** files（{ path, type, body }）を束ねる。{ key, body } を返す。 */
export function encodeBundle(files) {
  const key = bundleKey(files);
  const head = Buffer.from(JSON.stringify({ format: BUNDLE_FORMAT, key, files: files.map(f => ({ path: f.path, type: f.type, size: f.body.length })) }), 'utf8');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(head.length);
  return { key, body: Buffer.concat([MAGIC, len, head, ...files.map(f => f.body)]) };
}

export const validBundleKey = key => typeof key === 'string' && KEY_RE.test(key);
