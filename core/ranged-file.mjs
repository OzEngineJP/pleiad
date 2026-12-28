// ファイルを範囲（Range）に応えて流す共通の口。全体をメモリに読まない。
// 使う所: 隔離の origin の束・鍵のファイル（core/isolated-routes.mjs）、提示の原本（/present-body?id）、ホストのファイル（/local-file）。
// 決まり（RFC 9110）: 単一の範囲だけ解く（複数・解けないものは全体を 200）。範囲外は 416（Content-Range: bytes */全長）。
// If-Range が版（ETag）と違えば全体を 200 で返す（違う版の部分を混ぜない）。If-Match が違えば 412。If-None-Match が合えば 304。
// HEAD は同じヘッダーで本文を送らない。受け手が閉じたら読むのも止める。
import { createReadStream } from 'node:fs';
import { verifiedFs } from './protected-path.mjs';

/**
 * Range ヘッダーを size バイトのファイルに当てる。単一の範囲（bytes=a-b・a-・-n）だけ解く。
 * 返すのは { start, end }（両端を含む）・'unsatisfiable'（416）・null（範囲なし・解けない・複数なので全体を 200 で返す。RFC 9110 は無視してよいとしている）
 */
export function parseRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(String(header ?? '').trim());
  if (!match || (match[1] === '' && match[2] === '') || size === 0) return null;
  let start, end;
  if (match[1] === '') {
    const suffix = Number(match[2]);
    if (!Number.isSafeInteger(suffix)) return null;
    if (suffix === 0) return 'unsatisfiable';
    start = Math.max(0, size - suffix); end = size - 1;
  } else {
    start = Number(match[1]); end = match[2] === '' ? Infinity : Number(match[2]);
    if (!Number.isSafeInteger(start) || (end !== Infinity && !Number.isSafeInteger(end)) || end < start) return null;
    if (start >= size) return 'unsatisfiable';
    end = Math.min(end, size - 1);
  }
  return { start, end };
}

/**
 * ファイルの start〜end（両端を含む）だけを流して返す。読めなくなったら接続を切る。受け手が閉じたら読むのを止める。
 * verified: file は検査（core/file-preview.mjs の inspectFile）を通した実体のパス。検査の後に差し替わっていれば流さない
 */
export function pipeFile(req, res, file, start, end, { verified = false } = {}) {
  if (req.method === 'HEAD') return res.end();
  const stream = createReadStream(file, { start, end, ...(verified ? { fs: verifiedFs } : {}) });
  stream.on('error', () => res.destroy());
  res.on('close', () => stream.destroy());
  stream.pipe(res);
}

/** If-Match・If-None-Match の値に etag が入っているか（* はどれにも合う。弱い印 W/ は外して比べる） */
function listed(header, etag) {
  if (header === undefined || !etag) return false;
  const strong = value => value.trim().replace(/^W\//, '');
  return String(header).split(',').some(value => value.trim() === '*' || strong(value) === strong(etag));
}

/**
 * ファイルを Range に応えて返す。中身はそのまま流す（書き換えない）。
 * size は検査したときの長さで、それより後ろは送らない（途中で伸びても Content-Length を超えない）。
 * validator は版の etag（If-Range・If-Match・If-None-Match と突き合わせる。無ければ If-Range 付きの範囲は全体で返す）。
 * headers に etag が無ければ validator を etag として付ける。verified は pipeFile と同じ
 */
export function serveRanged(req, res, { file, size, headers = {}, validator = null, verified = false }) {
  const base = { ...headers, ...(validator && !headers.etag ? { etag: validator } : {}), 'accept-ranges': 'bytes',
    'access-control-expose-headers': 'Content-Range, Accept-Ranges, Content-Length, ETag' };
  if (validator && req.headers['if-match'] !== undefined && !listed(req.headers['if-match'], validator)) {
    res.writeHead(412, { ...base, 'content-length': 0 });
    return res.end();
  }
  if (validator && listed(req.headers['if-none-match'], validator)) {
    const { 'content-length': _, 'content-disposition': __, ...rest } = base;
    res.writeHead(304, rest);
    return res.end();
  }
  const ifRange = req.headers['if-range'];
  const range = ifRange !== undefined && ifRange !== validator ? null : parseRange(req.headers.range, size);
  if (range === 'unsatisfiable') {
    res.writeHead(416, { ...base, 'content-range': `bytes */${size}`, 'content-length': 0 });
    return res.end();
  }
  if (!range) {
    res.writeHead(200, { ...base, 'content-length': size });
    return size === 0 ? res.end() : pipeFile(req, res, file, 0, size - 1, { verified });
  }
  res.writeHead(206, { ...base, 'content-range': `bytes ${range.start}-${range.end}/${size}`, 'content-length': range.end - range.start + 1 });
  return pipeFile(req, res, file, range.start, range.end, { verified });
}
