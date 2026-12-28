// 会話や画面に中身を渡さない場所（Pleiad のデータ置き場・/proc）の判定と、開いたファイルの実体で確かめてから読むための口。
// プレビュー（core/file-preview.mjs）と、作業フォルダーの指示・設定の探索（core/context-scan.mjs・core/hooks-config.mjs・core/mcp-config.mjs など）が使う。
// パスを調べてから開くと、その間にリンクへ差し替えられる。先に開き、開いたものの実体のパスで断る。
import fs from 'node:fs/promises';
import { close, constants, open, read, readlink } from 'node:fs';
import path from 'node:path';
import { dataDirFromEnv } from './paths.cjs';

export function containsPath(root, file) {
  if (process.platform === 'win32') { root = root.toLowerCase(); file = file.toLowerCase(); }
  const rel = path.relative(root, file);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

/** 実体のパス real が渡さない場所なら 'proc' か 'data'、そうでなければ null。dataDir は実体のパス（無ければ /proc だけを見る） */
export function protectedPlace(real, dataDir = null) {
  if (process.platform !== 'win32' && containsPath('/proc', real)) return 'proc';
  return dataDir && containsPath(dataDir, real) ? 'data' : null;
}

/** 探索の行（または探す場所）が、利用者自身の設定の決まった置き場のものか。足した場所（root）は含めない */
export const ownPlace = ({ scope, root }) => scope === 'user' && !root;

/** 渡さない場所だったときの誤りの code */
export const PROTECTED_PATH = 'PROTECTED_PATH';
const refuse = () => Object.assign(new Error('protected path'), { code: PROTECTED_PATH });

const realDataDir = async dir => (dir ? fs.realpath(dir).catch(() => path.resolve(dir)) : null);

// 名前付きパイプに差し替えられても、書き手を待って止まらない（Windows には無い指定）
const READ = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0);
const DELETED = ' (deleted)';

/** 開いたファイルの実体のパス。Linux は開いたものから引く。ほかの OS は、開いた後のパスから引く */
async function openedPath(handle, file) {
  if (process.platform !== 'linux') return fs.realpath(file);
  return fs.readlink(`/proc/self/fd/${handle.fd}`);
}

/**
 * file を開き、実体が渡さない場所でなければ { handle, real, stat, place } を返す（閉じるのは呼んだ側）。渡さない場所なら code が PROTECTED_PATH の誤り。
 * own: 利用者自身の設定の決まった置き場（全体の CLAUDE.md など）。その置き場がデータ置き場の中にあるホストでも読む
 */
export async function openUnprotected(file, { dataDir = dataDirFromEnv(), own = false } = {}) {
  const handle = await fs.open(file, READ);
  try {
    const stat = await handle.stat();
    let real = await openedPath(handle, file);
    if (stat.nlink === 0 && real.endsWith(DELETED)) real = real.slice(0, -DELETED.length);
    const place = protectedPlace(real, await realDataDir(dataDir));
    if (place && !(own && place === 'data')) throw refuse();
    return { handle, real, stat, place };
  } catch (error) { await handle.close().catch(() => {}); throw error; }
}

/** openUnprotected で開いて全部読む。普通のファイルでない・maxBytes を超えるなら null */
export async function readUnprotected(file, { maxBytes = Infinity, ...options } = {}) {
  const { handle, real, stat } = await openUnprotected(file, options);
  try {
    if (!stat.isFile() || stat.size > maxBytes) return null;
    const buffer = Buffer.alloc(Math.min(stat.size, maxBytes) + 1);
    let size = 0;
    for (;;) {
      const { bytesRead } = await handle.read(buffer, size, buffer.length - size, size);
      size += bytesRead;
      if (!bytesRead || size === buffer.length) break;
    }
    if (size > stat.size) return null;   // 読んでいる間に育った
    return { body: buffer.subarray(0, size), real, stat };
  } finally { await handle.close(); }
}

/** 渡さない場所の中のフォルダー・ファイルか（中身を読まず、名前の一覧を出す前に見る）。無いパスは false */
export async function isProtectedPath(file, { dataDir = dataDirFromEnv(), own = false } = {}) {
  const real = await fs.realpath(file).catch(() => null);
  if (!real) return false;
  const place = protectedPlace(real, await realDataDir(dataDir));
  return Boolean(place) && !(own && place === 'data');
}

const sameOpened = (opened, real) => opened === real || opened === real + DELETED;

/** 検査を通した実体のパス real を開き直す。検査の後に別のものへ差し替わっていれば断る（Linux。検査した時と同じ場所のものだけを開く） */
export async function openVerified(real) {
  const handle = await fs.open(real, READ);
  try {
    if (process.platform === 'linux' && !sameOpened(await openedPath(handle, real), real)) throw refuse();
    return handle;
  } catch (error) { await handle.close().catch(() => {}); throw error; }
}

/** createReadStream の fs に渡すと、openVerified と同じ開き方と確かめをしてから流す */
export const verifiedFs = {
  read, close,
  open(real, flags, mode, done) {
    open(real, READ, mode, (error, fd) => {
      if (error || process.platform !== 'linux') return done(error, fd);
      readlink(`/proc/self/fd/${fd}`, (failure, opened) => {
        if (!failure && sameOpened(opened, real)) done(null, fd);
        else close(fd, () => done(failure ?? refuse()));
      });
    });
  },
};
