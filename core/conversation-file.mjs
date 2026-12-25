// 会話の本文のファイル（conversations/<id>.json）の読み書き。形を知っているのはここだけで、ほかの所は必ずここを通す。
//
// 中身は zstd で圧縮した JSON。前の版が書いた平文の JSON も読める。名前は同じままで、先頭の 4 バイト（zstd の印。JSON は決して
// この並びで始まらない）で見分ける。1 会話のファイルはいつも 1 つなので、2 つの形のどちらが新しいかを選ぶ場面は無い。
//
// 書くときは、一時ファイルに書いてディスクに届かせ、それを読み戻して展開し、元と同じと確かめてから名前を置き換える。
// どこで落ちても、元のファイルか新しいファイルのどちらかが完全な形で残る。
// 展開できない・長さの合わない・どちらの形でもないファイルは投げる（空の会話として返すと、次の保存が本文を消す。
// 圧縮の印が壊れた中身を平文として返すと、図の片付けが参照を見失って使っている図を消す）。
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { constants as bufferConstants } from 'node:buffer';
import { promisify } from 'node:util';
import { renameRetry } from './atomic-file.mjs';

const zstdCompress = promisify(zlib.zstdCompress);
const zstdDecompress = promisify(zlib.zstdDecompress);

const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
// 1,236 件の会話で測って、縮み方（0.19 倍）と速さ（圧縮 292 MB/s）の釣り合いがよかった段
const LEVEL = 3;
// 1 回に出す量。既定の 16 KiB では、100 MB の会話で行き来が数千回になる
const CHUNK_MAX = 1024 * 1024;
const CHUNK_MIN = 64;
const chunkFor = length => Math.min(CHUNK_MAX, Math.max(CHUNK_MIN, length));

export const isCompressed = buf => buf.length >= MAGIC.length && buf.subarray(0, MAGIC.length).equals(MAGIC);

const damaged = (reason, cause) => Object.assign(new Error(`conversation file is damaged: ${reason}`, cause ? { cause } : {}), { code: 'CONVERSATION_DAMAGED' });

/**
 * 圧縮した時に書いた、元の長さ（zstd のフレームの Frame_Content_Size）。
 * Node 22 の展開は、途中で切れたデータをエラーにせず途中までの中身を返すので、展開した長さをこれと比べて見つける
 */
export function contentLength(buf) {
  const flags = buf[4] ?? 0, single = (flags >> 5) & 1, kind = flags >> 6;
  const at = 5 + (single ? 0 : 1) + [0, 1, 2, 4][flags & 3];
  const bytes = kind ? 1 << kind : single;
  if (!bytes || buf.length < at + bytes) throw damaged('no content length');
  const length = bytes === 8 ? Number(buf.readBigUInt64LE(at)) : buf.readUIntLE(at, bytes) + (kind === 1 ? 256 : 0);
  if (length > bufferConstants.MAX_LENGTH) throw damaged('impossible content length');
  return length;
}

const expandOptions = length => ({ chunkSize: chunkFor(length), maxOutputLength: Math.max(1, length) });

function checked(out, length) {
  if (out.length !== length) throw damaged(`expanded to ${out.length} of ${length} bytes`);
  return out;
}

function pack(raw) {
  return zstdCompress(raw, { chunkSize: chunkFor(raw.length), pledgedSrcSize: raw.length,
    params: { [zlib.constants.ZSTD_c_compressionLevel]: LEVEL, [zlib.constants.ZSTD_c_checksumFlag]: 1 } });
}

// 平文の会話の先頭（{）。前の版の書き手はどれもここから書き始めていて、空白や BOM は付かない
const PLAIN_START = 0x7b;

function plain(buf) {
  if (buf[0] !== PLAIN_START) throw damaged('neither compressed nor JSON');
  return buf;
}

/** ファイルの中身（どちらの形でも）を、JSON のバイト列にする */
export async function unpack(buf) {
  if (!isCompressed(buf)) return plain(buf);
  const length = contentLength(buf);
  let out;
  try { out = await zstdDecompress(buf, expandOptions(length)); }
  catch (error) { throw damaged(error?.message ?? 'cannot expand', error); }
  return checked(out, length);
}

/** unpack の同期版（停止中の置き場の読み取り）。展開した後の大きさは、展開する前に contentLength で確かめられる */
export function unpackSync(buf) {
  if (!isCompressed(buf)) return plain(buf);
  const length = contentLength(buf);
  let out;
  try { out = zlib.zstdDecompressSync(buf, expandOptions(length)); }
  catch (error) { throw damaged(error?.message ?? 'cannot expand', error); }
  return checked(out, length);
}

/** 会話のファイルの JSON の文字列。無ければ ENOENT、壊れていれば CONVERSATION_DAMAGED で投げる */
export async function readConversationText(file) {
  return (await unpack(await fs.readFile(file))).toString('utf8');
}

/** raw を圧縮した一時ファイルを file の隣に作り、読み戻して raw に戻ると確かめる。戻り値は一時ファイルのパス */
async function stage(file, raw) {
  const tmp = `${file}.${crypto.randomUUID()}.tmp`;
  try {
    await fs.writeFile(tmp, await pack(raw), { flag: 'wx', flush: true });
    if (!(await unpack(await fs.readFile(tmp))).equals(raw)) throw damaged('the written copy differs from the source');
    return tmp;
  } catch (error) { await discard(tmp); throw error; }
}

const discard = tmp => fs.rm(tmp, { force: true }).catch(() => {});

/** 会話のファイルを text（JSON）で置き換える */
export async function writeConversationText(file, text) {
  const tmp = await stage(file, Buffer.from(text, 'utf8'));
  try { await renameRetry(tmp, file); } finally { await discard(tmp); }
}

/**
 * 平文の JSON のファイルなら、読んだときの stat を返す。圧縮済み・JSON の形で終わっていない（途中で切れた・空）ものは null。
 * 先頭と末尾の 1 バイトずつしか読まない（起動のたびに全部の会話を見る）
 */
async function plainStat(file) {
  const handle = await fs.open(file, 'r');
  try {
    const stat = await handle.stat();
    const ends = Buffer.alloc(2);
    if (stat.size < ends.length) return null;
    await handle.read(ends, 0, 1, 0);
    if (ends[0] !== PLAIN_START) return null;
    await handle.read(ends, 1, 1, stat.size - 1);
    return ends[1] === 0x7d ? stat : null;   // }
  } finally { await handle.close(); }
}

/** 休む。0 以下でも 1 回は手放す。signal で止めると、すぐ返る */
function rest(ms, signal) {
  return new Promise(resolve => {
    if (signal.aborted) return resolve();
    if (!(ms > 0)) return void setImmediate(resolve);
    const done = () => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve(); };
    const timer = setTimeout(done, ms);
    timer.unref();
    signal.addEventListener('abort', done, { once: true });
  });
}

/** 休む時間は、直前の 1 件にかかった時間のこの倍（動いている割合を 1 割に抑える） */
export const REST_RATIO = 9;
// 容量不足・ディスクの故障のように、どの会話でも続く失敗であきらめる数。次の起動でまた試す
const MAX_FAILURES = 5;
const LEFTOVER = /^(.+\.json)\.[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.tmp$/;

// 平文のファイルが残っていない置き場の印。この形式の番号（core/data-schema.mjs の 9）の置き場には、前の版は平文を書き足せない
const DONE_MARK = '.compressed';

/**
 * dir に残っている平文の会話のファイルを、1 件ずつ休みながら圧縮した形に置き換える。どのファイルが済んだかは先頭で分かるので、
 * 途中で止まっても次の起動が残りをやる。1 つも残らなければ印を置き、次からはファイルを開かない（1 万件では、開くだけで何分もかかる）。
 * 前の起動が落ちて残った一時ファイルは、印があっても消す。
 * @param {object} deps
 * @param {(name: string) => boolean} deps.busy 使っている会話か（飛ばす。使った会話は、次の保存で圧縮した形になる）
 * @param {(name: string, commit: () => Promise<boolean>) => Promise<boolean>} deps.replace ほかの保存と重ならない所で commit を呼ぶ
 */
export async function compressPlainFiles({ dir, busy, replace, signal, restRatio = REST_RATIO, startedAt = performance.timeOrigin, log = () => {} }) {
  const result = { converted: 0, before: 0, after: 0, failed: 0 };
  let names;
  try { names = await fs.readdir(dir); }
  catch (error) { if (error.code === 'ENOENT') return result; throw error; }
  const known = new Set(names), marked = known.has(DONE_MARK);
  let left = 0;
  for (const name of marked ? names.filter(name => LEFTOVER.test(name)) : names) {
    if (signal.aborted) break;
    const began = performance.now(), file = path.join(dir, name);
    try {
      const leftover = LEFTOVER.exec(name);
      if (leftover) {
        // 本体があるものだけ（置き換えの前に落ちた書きかけ）。この起動が書いている最中のものには触らない
        if (known.has(leftover[1]) && (await fs.stat(file)).mtimeMs < startedAt) await fs.rm(file, { force: true });
      } else if (name.endsWith('.json')) {
        const plain = await plainStat(file);
        const sizes = plain && !busy(name) ? await compressOne(file, plain, commit => replace(name, commit)) : null;
        if (sizes) { result.converted++; result.before += sizes.before; result.after += sizes.after; }
        else if (plain) left++;
      }
    } catch (error) {
      // 見ている間に消された会話
      if (error?.code !== 'ENOENT') {
        log(name, error);
        if (++result.failed >= MAX_FAILURES) break;
      }
    }
    await rest((performance.now() - began) * restRatio, signal);
  }
  if (!marked && !left && !result.failed && !signal.aborted) await fs.writeFile(path.join(dir, DONE_MARK), '');
  return result;
}

/** 平文の 1 件を置き換える。重い所（圧縮と確かめ）は先に済ませ、ほかの保存を待たせるのは名前の置き換えの間だけにする */
async function compressOne(file, plain, replace) {
  const same = stat => stat.size === plain.size && stat.mtimeMs === plain.mtimeMs;
  const raw = await fs.readFile(file);
  if (raw.length !== plain.size) return null;
  const tmp = await stage(file, raw);
  try {
    const { size } = await fs.stat(tmp);
    const done = await replace(async () => {
      // 圧縮している間に保存・削除されていたら、古い中身で上書きしない
      if (!same(await fs.stat(file))) return false;
      await renameRetry(tmp, file);
      return true;
    });
    return done ? { before: raw.length, after: size } : null;
  } finally { await discard(tmp); }
}
