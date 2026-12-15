// 止まったホストの読み取り専用ファイル読み込み。
// シンボリックリンク（O_NOFOLLOW + 経路の各段の lstat）・通常ファイル以外・サイズ上限を拒否し、
// 元のボリュームへ一切書き込まずに読む。DB のコピーも 1 MiB ずつの塊で行い、コンテナのメモリ上限内に収める。
import fs from 'node:fs';
import path from 'node:path';

export const READ_FILE_CAP = 64 * 1024 * 1024;
export const READ_DB_CAP = 256 * 1024 * 1024;
export const READ_INDEX_CAP = 8 * 1024 * 1024;
const COPY_CHUNK_BYTES = 1024 * 1024;
const OPEN_NOFOLLOW = fs.constants.O_NOFOLLOW ?? 0;
const OPEN_NONBLOCK = fs.constants.O_NONBLOCK ?? 0;

export class ReadTooLargeError extends Error {
  constructor(message = 'file exceeds read size limit') {
    super(message);
    this.name = 'ReadTooLargeError';
    this.code = 'TOO_LARGE';
  }
}

export class UnsafePathError extends Error {
  constructor(message = 'unsafe path in stopped volume') {
    super(message);
    this.name = 'UnsafePathError';
    this.code = 'UNSAFE_PATH';
  }
}

function relativeSegments(rootDir, targetPath) {
  const rootAbs = path.resolve(rootDir);
  const targetAbs = path.resolve(targetPath);
  const rel = path.relative(rootAbs, targetAbs);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new UnsafePathError('path escapes root directory');
  }
  const parts = rel.split(path.sep);
  for (const part of parts) {
    if (!part || part === '.' || part === '..' || part.includes('\0')) {
      throw new UnsafePathError('invalid path segment');
    }
  }
  return { rootAbs, targetAbs, parts };
}

/**
 * rootDir 配下の通常ファイルを、シンボリックリンクを一切辿らずに読み取り専用で開く。
 * 無ければ null（ENOENT / ENOTDIR）。シンボリックリンク・範囲外・通常ファイル以外は UnsafePathError。
 */
function openRegularNoFollow(rootDir, targetPath, cap) {
  const { rootAbs, targetAbs, parts } = relativeSegments(rootDir, targetPath);
  let rootReal;
  try {
    const rootStat = fs.lstatSync(rootAbs);
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
      throw new UnsafePathError('root directory is not a plain directory');
    }
    rootReal = fs.realpathSync(rootAbs);
  } catch (e) {
    if (e instanceof UnsafePathError) throw e;
    if (e?.code === 'ENOENT' || e?.code === 'ENOTDIR') return null;
    throw e;
  }

  let cur = rootAbs;
  for (let i = 0; i < parts.length; i++) {
    cur = path.join(cur, parts[i]);
    let st;
    try {
      st = fs.lstatSync(cur);
    } catch (e) {
      if (e?.code === 'ENOENT' || e?.code === 'ENOTDIR') return null;
      throw e;
    }
    if (st.isSymbolicLink()) throw new UnsafePathError('symbolic link is not allowed');
    if (i < parts.length - 1) {
      if (!st.isDirectory()) return null;
    } else {
      if (!st.isFile()) throw new UnsafePathError('target is not a regular file');
      if (st.size > cap) throw new ReadTooLargeError();
    }
  }

  if (!OPEN_NOFOLLOW) {
    // Windows では O_NOFOLLOW が無いため、realpath が rootReal 配下にあることも重ねて確かめる
    const targetReal = fs.realpathSync(targetAbs);
    const prefix = rootReal.endsWith(path.sep) ? rootReal : rootReal + path.sep;
    const cmp = process.platform === 'win32'
      ? (a, b) => a.toLowerCase().startsWith(b.toLowerCase())
      : (a, b) => a.startsWith(b);
    if (!cmp(targetReal, prefix)) throw new UnsafePathError('resolved path escapes root');
  }

  let fd;
  try {
    fd = fs.openSync(targetAbs, fs.constants.O_RDONLY | OPEN_NOFOLLOW | OPEN_NONBLOCK);
  } catch (e) {
    if (e?.code === 'ENOENT' || e?.code === 'ENOTDIR') return null;
    if (e?.code === 'ELOOP') throw new UnsafePathError('symbolic link is not allowed');
    throw e;
  }

  try {
    const info = fs.fstatSync(fd);
    if (!info.isFile()) throw new UnsafePathError('target is not a regular file');
    if (info.size > cap) throw new ReadTooLargeError();
    return { fd, size: info.size };
  } catch (e) {
    try { fs.closeSync(fd); } catch { /* 閉じるだけ */ }
    throw e;
  }
}

/** ファイルを同期で Buffer として読む。無ければ null。上限超過は ReadTooLargeError、リンク等は UnsafePathError */
export function readBufferOptionalSync(rootDir, targetPath, cap = READ_FILE_CAP) {
  const opened = openRegularNoFollow(rootDir, targetPath, cap);
  if (!opened) return null;
  const { fd, size } = opened;
  try {
    const chunks = [];
    let total = 0;
    const step = Math.min(Math.max(size, 4096), COPY_CHUNK_BYTES);
    const buf = Buffer.allocUnsafe(step);
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break;
      total += n;
      if (total > cap) throw new ReadTooLargeError();
      chunks.push(Buffer.from(buf.subarray(0, n)));
    }
    return chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, total);
  } finally {
    try { fs.closeSync(fd); } catch { /* 閉じるだけ */ }
  }
}

/** ファイルを同期で UTF-8 文字列として読む。無ければ ENOENT を投げる（store の契約に合わせる） */
export function readTextSafeSync(rootDir, targetPath, cap = READ_INDEX_CAP) {
  const buf = readBufferOptionalSync(rootDir, targetPath, cap);
  if (buf === null) {
    const err = new Error(`ENOENT: no such file: ${targetPath}`);
    err.code = 'ENOENT';
    throw err;
  }
  return buf.toString('utf8');
}

/** 非同期版 readTextSafeSync（createChannelStore / createBotStore の readFile 口に渡す） */
export async function readTextSafe(rootDir, targetPath, cap = READ_INDEX_CAP) {
  return readTextSafeSync(rootDir, targetPath, cap);
}

/** ソースを検証して安全なファイルなら targetPath へ 1 MiB ずつ写す。無ければ false、写したら true */
export function copyFileSafeSync(rootDir, sourcePath, targetPath, cap = READ_DB_CAP) {
  const opened = openRegularNoFollow(rootDir, sourcePath, cap);
  if (!opened) return false;
  const { fd: srcFd } = opened;
  let dstFd = null;
  try {
    dstFd = fs.openSync(targetPath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC, 0o600);
    const buf = Buffer.allocUnsafe(COPY_CHUNK_BYTES);
    let total = 0;
    for (;;) {
      const n = fs.readSync(srcFd, buf, 0, buf.length, null);
      if (n === 0) break;
      total += n;
      if (total > cap) throw new ReadTooLargeError();
      let written = 0;
      while (written < n) {
        written += fs.writeSync(dstFd, buf, written, n - written);
      }
    }
    return true;
  } catch (e) {
    if (dstFd !== null) {
      try { fs.closeSync(dstFd); } catch { /* 閉じるだけ */ }
      dstFd = null;
    }
    try { fs.rmSync(targetPath, { force: true }); } catch { /* 掃除だけ */ }
    throw e;
  } finally {
    try { fs.closeSync(srcFd); } catch { /* 閉じるだけ */ }
    if (dstFd !== null) {
      try { fs.closeSync(dstFd); } catch { /* 閉じるだけ */ }
    }
  }
}

/** ファイルの存在・安全性・サイズだけを確かめる（暗号化や巨大ファイルの事前検査用）。無ければ null */
export function inspectFileSafeSync(rootDir, targetPath, cap = READ_FILE_CAP) {
  const opened = openRegularNoFollow(rootDir, targetPath, cap);
  if (!opened) return null;
  const { fd, size } = opened;
  try {
    const head = Buffer.alloc(64);
    const n = fs.readSync(fd, head, 0, head.length, 0);
    return { size, head: head.subarray(0, n) };
  } finally {
    try { fs.closeSync(fd); } catch { /* 閉じるだけ */ }
  }
}
