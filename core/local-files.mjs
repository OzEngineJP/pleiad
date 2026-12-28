import path from "node:path";
import { inspectFile, readBounded } from './file-preview.mjs';
import { serveRanged } from './ranged-file.mjs';

const IMAGE_TYPES = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
  ".gif": "image/gif", ".webp": "image/webp", ".avif": "image/avif", ".ico": "image/x-icon" };
// 動画は inline で配る（<video> がそのまま範囲で読めるように。web/ui/preview/kinds.ts の VIDEO_EXT と同じ拡張子）
const VIDEO_TYPES = { ".mp4": "video/mp4", ".m4v": "video/mp4", ".webm": "video/webm",
  ".mov": "video/quicktime", ".ogv": "video/ogg" };
const MEDIA_TYPES = { ...IMAGE_TYPES, ...VIDEO_TYPES };

const ATTR_CHAR = /^[A-Za-z0-9!#$&+\-.^_`|~]$/;
function encodeExtValue(value) {
  let out = "";
  for (const byte of Buffer.from(value, "utf8")) {
    const char = String.fromCharCode(byte);
    out += ATTR_CHAR.test(char) ? char : `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  return out;
}

/** content-disposition の値（名前は RFC 5987 の形で入れる） */
export function contentDisposition(inline, name) {
  return `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeExtValue(name)}`;
}

function localHeaders(file, download) {
  const mime = MEDIA_TYPES[path.extname(file).toLowerCase()];
  return {
    "content-type": mime ?? "application/octet-stream",
    "content-disposition": contentDisposition(mime && !download, path.basename(file)),
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; sandbox",
  };
}

/** Only authenticated requests reach here. Apply the host's file access policy. ページ（core/pages-routes.mjs）が全部読んで返す */
export async function readLocalFile(requested, access, { maxBytes = 32 * 1024 * 1024, download = false } = {}) {
  const { file, stat } = await inspectFile(requested, access);
  if (!stat.isFile() || stat.size > maxBytes) throw new Error("unsupported file");
  const body = await readBounded(file, maxBytes);
  if (body.length > maxBytes) throw new Error("unsupported file");
  return { body, headers: { ...localHeaders(file, download), "cache-control": "private, no-store" } };
}

/**
 * 本体の画面の /local-file。全部は読まず、流して返す（大きさの上限は無い。メモリに載せない）。
 * GET・HEAD と範囲（Range・If-Range・If-Match）を受ける（core/ranged-file.mjs）。版の印は大きさと更新時刻（"<size>-<mtimeMs>"）で、
 * 読んでいる間にファイルが変わったら、前の印で頼んだ続きの範囲は全体（200）で返し直す（違う版を混ぜない）
 */
export async function serveLocalFile(req, res, requested, access, { download = false } = {}) {
  const { file, stat } = await inspectFile(requested, access);
  if (!stat.isFile()) throw new Error("unsupported file");
  serveRanged(req, res, {
    file, size: stat.size, verified: true,
    validator: `"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`,
    headers: { ...localHeaders(file, download), "cache-control": "private, no-cache" },
  });
}
