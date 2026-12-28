// 提示・添付の原本（1 件 500,000,000 バイトまで）の情報と保存。
// 会話の記録とライブのイベントには、原本の参照と表示の判定に要る情報（file）だけを載せ、本文は載せない。
// バイト列は /present-body?sessionId&id（core/server.mjs）が範囲で配る（core/ranged-file.mjs）。
//
// 記録の file の形（cleanFile がそろえる）:
//   { name, mime, type, size, sha256?, store, mtimeMs?, pixels?: { width, height }, tooLarge? }
//   type   image | html | markdown | code | text | table | pdf | video | audio | other（表示の判定の種類）
//   store  blob:   Pleiad が写した原本（<データ置き場>/viz-blobs/<sha256>。可視化の入口。写したら変えない）
//          upload: 添付置き場の原本（写さない。size と mtimeMs が記録と合うときだけ配る）
//          path:   ホストのファイルのパス（今のファイル。/local-file で読む）
//   tooLarge 500,000,000 バイトを超えた（保存しない。画面は［保存］だけ）
//
// ここの読む口（imagePixels・hashFile・storeOriginal）には、検査（core/file-preview.mjs の inspectFile）を通した実体のパスを渡す。
// 検査の後に差し替わっていれば読まない（core/protected-path.mjs の openVerified）
import fs from 'node:fs/promises';
import { createReadStream, createWriteStream } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { imageSize, sniffImage } from './image-import.mjs';
import { blobDir, isHash } from './viz-bundle.mjs';
import { openVerified, verifiedFs } from './protected-path.mjs';

/** 原本 1 件の上限（等号を含む）。500 MiB ではなく 500 MB */
export const PRESENT_MAX_BYTES = 500_000_000;

const TYPES = ['image', 'html', 'markdown', 'code', 'text', 'table', 'pdf', 'video', 'audio', 'other'];
const STORES = ['blob', 'upload', 'path'];

const MIME = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif',
  '.bmp': 'image/bmp', '.ico': 'image/x-icon', '.svg': 'image/svg+xml',
  '.html': 'text/html', '.htm': 'text/html', '.md': 'text/markdown', '.markdown': 'text/markdown', '.mdx': 'text/markdown',
  '.txt': 'text/plain', '.text': 'text/plain', '.log': 'text/plain', '.csv': 'text/csv', '.tsv': 'text/tab-separated-values',
  '.json': 'application/json', '.xml': 'application/xml', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.pdf': 'application/pdf',
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.ogv': 'video/ogg',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.oga': 'audio/ogg', '.m4a': 'audio/mp4', '.flac': 'audio/flac',
  '.aac': 'audio/aac', '.opus': 'audio/ogg',
};
const CODE = new Set(('js mjs cjs jsx ts tsx json jsonc yaml yml toml xml css scss less py rb rs go java kt swift c h cpp hpp cs php lua r dart ' +
  'vue svelte sh bash zsh ps1 bat cmd sql ini cfg conf env gitignore dockerfile makefile').split(' '));

/** 名前（拡張子）から MIME。分からなければ application/octet-stream */
export function mimeOf(name) {
  return MIME[path.extname(String(name ?? '')).toLowerCase()] ?? 'application/octet-stream';
}

/** 表示の判定の種類（名前と MIME から） */
export function fileType(name, mime = mimeOf(name)) {
  const base = path.basename(String(name ?? '')).toLowerCase();
  const ext = path.extname(base).slice(1);
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'audio';
  if (mime === 'application/pdf') return 'pdf';
  if (mime === 'text/html') return 'html';
  if (mime === 'text/markdown') return 'markdown';
  if (ext === 'csv' || ext === 'tsv') return 'table';
  if (CODE.has(ext) || (!ext && CODE.has(base))) return 'code';
  if (mime === 'text/plain') return 'text';
  return 'other';
}

export class PresentFileError extends Error {
  constructor(code, message = code) { super(message); this.code = code; }
}

/** 先頭の 256 KiB から画像の画素数を読む。画像でない・読めなければ null（SVG は持たない） */
export async function imagePixels(file) {
  const handle = await openVerified(file).catch(() => null);
  if (!handle) return null;
  try {
    const head = Buffer.alloc(256 * 1024);
    const { bytesRead } = await handle.read(head, 0, head.length, 0);
    const buf = head.subarray(0, bytesRead);
    const kind = sniffImage(buf);
    const size = kind ? imageSize(buf, kind) : null;
    return size && size.width > 0 && size.height > 0 ? size : null;
  } catch { return null; } finally { await handle.close(); }
}

/** 小分けに読みながら長さと SHA-256 を出す（写さない）。上限を超えたら PresentFileError('too-large') */
export async function hashFile(file, { maxBytes = PRESENT_MAX_BYTES } = {}) {
  const hash = crypto.createHash('sha256');
  let size = 0;
  for await (const chunk of createReadStream(file, { fs: verifiedFs })) {
    size += chunk.length;
    if (size > maxBytes) throw new PresentFileError('too-large');
    hash.update(chunk);
  }
  return { sha256: hash.digest('hex'), size };
}

/**
 * 原本を viz-blobs/<sha256> に写す（同じ中身があれば写さず時刻だけ進める。片付けの猶予の内に入れる）。
 * 一時ファイル（copy.<12 桁>.tmp）に小分けに書きながら長さとハッシュを出し、終わってから名前を変える。
 * utf8: true は UTF-8 として読めるかも確かめる（読めなければ PresentFileError('not-utf8')）。上限を超えたら PresentFileError('too-large')
 * @returns {Promise<{ sha256: string, size: number }>}
 */
export async function storeOriginal(dataDir, file, { utf8 = false, maxBytes = PRESENT_MAX_BYTES } = {}) {
  const dir = blobDir(dataDir);
  await fs.mkdir(dir, { recursive: true });
  const temp = path.join(dir, `copy.${crypto.randomBytes(6).toString('hex')}.tmp`);
  const hash = crypto.createHash('sha256');
  const decoder = utf8 ? new TextDecoder('utf-8', { fatal: true }) : null;
  let size = 0;
  const check = chunk => {
    size += chunk.length;
    if (size > maxBytes) throw new PresentFileError('too-large');
    hash.update(chunk);
    if (decoder) {
      try { decoder.decode(chunk, { stream: true }); } catch { throw new PresentFileError('not-utf8'); }
    }
  };
  try {
    await pipeline(createReadStream(file, { fs: verifiedFs }), async function* (source) {
      for await (const chunk of source) { check(chunk); yield chunk; }
      if (decoder) {
        try { decoder.decode(); } catch { throw new PresentFileError('not-utf8'); }
      }
    }, createWriteStream(temp, { flags: 'wx' }));
    const sha256 = hash.digest('hex');
    await placeBlob(dir, temp, sha256);
    return { sha256, size };
  } catch (error) {
    await fs.rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}

/** 一時ファイルを中身の名前にする。同じ名前があれば一時ファイルを捨てて時刻だけ進める */
async function placeBlob(dir, temp, sha256) {
  const file = path.join(dir, sha256);
  const now = new Date();
  if (await fs.utimes(file, now, now).then(() => true, () => false)) { await fs.rm(temp, { force: true }); return; }
  try { await fs.rename(temp, file); }
  catch (error) {
    // 同じ中身を別の書き手が先に置いた（Windows は置き換えを断ることがある）
    await fs.rm(temp, { force: true }).catch(() => {});
    if (!(await fs.stat(file).then(s => s.isFile(), () => false))) throw error;
  }
}

const validPixels = p => p && Number.isSafeInteger(p.width) && Number.isSafeInteger(p.height) && p.width > 0 && p.height > 0;

/** 記録に持つ file の形を確かめて、決まった項目だけ残す（形が合わなければ null） */
export function cleanFile(file) {
  if (!file || typeof file !== 'object' || !STORES.includes(file.store)) return null;
  if (!Number.isSafeInteger(file.size) || file.size < 0) return null;
  const tooLarge = file.size > PRESENT_MAX_BYTES;
  // 上限を超えたものは保存しない（パスの参照だけ）。保存したものはハッシュで指す
  if (tooLarge && file.store !== 'path') return null;
  if (file.store !== 'path' && !isHash(file.sha256)) return null;
  const mime = typeof file.mime === 'string' && /^[a-z]+\/[a-z0-9.+-]{1,100}$/i.test(file.mime) ? file.mime.toLowerCase() : 'application/octet-stream';
  return {
    name: String(file.name ?? '').slice(0, 300), mime, type: TYPES.includes(file.type) ? file.type : 'other', size: file.size,
    ...(isHash(file.sha256) ? { sha256: file.sha256 } : {}),
    store: file.store,
    ...(Number.isFinite(file.mtimeMs) && file.store !== 'blob' ? { mtimeMs: file.mtimeMs } : {}),
    ...(validPixels(file.pixels) ? { pixels: { width: file.pixels.width, height: file.pixels.height } } : {}),
    ...(tooLarge ? { tooLarge: true } : {}),
  };
}

/**
 * ファイルの情報（file の形）を作る。store: blob は stored（storeOriginal の返り）を、upload は hash（hashFile の返り）を持つ。
 * 画像は先頭から画素数を読む（分かれば）
 */
export async function describeFile(real, stat, { store, stored = null, name = path.basename(real) } = {}) {
  const mime = mimeOf(name), type = fileType(name, mime);
  const pixels = type === 'image' && stat.size <= PRESENT_MAX_BYTES ? await imagePixels(real) : null;
  return cleanFile({
    name, mime, type, size: stored?.size ?? stat.size, sha256: stored?.sha256, store,
    mtimeMs: stat.mtimeMs, pixels,
  });
}
