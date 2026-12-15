import { BUNDLE_FORMAT, bundleKey } from '../../core/remote/static-bundle.mjs';

const MAGIC = Buffer.from('PLSB', 'latin1');
const validBundleKey = key => typeof key === 'string' && /^[0-9a-f]{64}$/.test(key);
const PATH_RE = /^\/[A-Za-z0-9._\-/]+$/;

/** 束を読む。形・大きさ・key が合わなければ例外。{ key, files: Map<path, { type, body }> } を返す。 */
export function decodeBundle(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 8 || !buf.subarray(0, 4).equals(MAGIC)) throw new Error('static bundle: bad magic');
  const headLen = buf.readUInt32BE(4);
  if (headLen > buf.length - 8) throw new Error('static bundle: bad header length');
  const head = JSON.parse(buf.subarray(8, 8 + headLen).toString('utf8'));
  if (head?.format !== BUNDLE_FORMAT || !validBundleKey(head.key) || !Array.isArray(head.files)) throw new Error('static bundle: bad header');
  const files = new Map();
  const list = [];
  let at = 8 + headLen;
  for (const f of head.files) {
    if (typeof f?.path !== 'string' || !PATH_RE.test(f.path) || f.path.includes('..') || typeof f.type !== 'string' || /[\r\n]/.test(f.type)
      || !Number.isSafeInteger(f.size) || f.size < 0 || at + f.size > buf.length) throw new Error('static bundle: bad entry');
    const body = buf.subarray(at, at + f.size);
    at += f.size;
    list.push({ path: f.path, type: f.type, body });
    files.set(f.path, { type: f.type, body });
  }
  if (at !== buf.length) throw new Error('static bundle: trailing bytes');
  if (bundleKey(list) !== head.key) throw new Error('static bundle: key mismatch');
  return { key: head.key, files };
}
