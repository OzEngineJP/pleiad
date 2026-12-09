// 同じ版の transcript を getMessages / getCompactions / outline / older で共有する。
// 追記しかない版は、前回の末尾の窓を照合してから差分だけを読み、増えた行だけを解釈する。
// 初めて開く大きい記録の全部読みは、行の解釈を TRANSCRIPT_PARSE_SLICE_MS ごとに区切って
// イベントループへ返す。
// 保持するのは解釈済みの行の「蒸留」形（claude-normalize.mjs。大きい行はバイト位置と選別に要る
// フィールドだけ）で、返す履歴は蒸留した message を行から読み直して戻す。
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createSessionParser, SLIM_MARK } from './claude-normalize.mjs';

export const TRANSCRIPT_CACHE_BYTES = 320 * 1024 * 1024;
export const TRANSCRIPT_CACHE_ENTRIES = 16;
// 全部読みの行の解釈を区切る長さ（ms）。この時間ごとに setImmediate でイベントループへ返す
export const TRANSCRIPT_PARSE_SLICE_MS = 20;
// 掃き出しの読み（bulk）が 1 回に読むバイト数。transcript 全体を Buffer にしない
export const TRANSCRIPT_STREAM_CHUNK_BYTES = 4 * 1024 * 1024;
// 追記かどうかの照合に使う窓: 先頭と末尾（書きかけの行を含む末尾）のバイト数
const APPEND_WINDOW = 4096;
const stamp = s => `${s.mtimeMs}:${s.size}:${s.ctimeMs}:${s.ino}:${s.dev}`;

/**
 * transcript のファイルだけを stat で探す。内容は読まない。
 * すべてのプロジェクトのフォルダーで ENOENT / ENOTDIR なら missing、1 つでも読めない場所があれば unknown、見つかれば present を返す。
 */
export async function statTranscriptFile(root, sessionId, { io = fs, onUnreadable = async () => {} } = {}) {
  if (!/^[A-Za-z0-9_-]+$/.test(String(sessionId ?? ''))) return { state: 'unknown' };
  let dirs;
  try { dirs = await io.readdir(root); }
  catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return { state: 'missing' };
    return { state: 'unknown', error };
  }
  let unreadable = null;
  for (const dir of dirs) {
    const file = path.join(root, dir, `${sessionId}.jsonl`);
    try {
      const stat = await io.stat(file);
      return { state: 'present', file, stat };
    } catch (error) {
      if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') continue;
      unreadable ??= error;
      await onUnreadable(error);
    }
  }
  return unreadable ? { state: 'unknown', error: unreadable } : { state: 'missing' };
}

/**
 * 前回の記録（size・ino・dev・window・head）と今の stat を突き合わせ、
 * 「同じファイルが末尾にだけ書き足された」と分かるときだけ前回の末尾の窓＋追加分のバイト列を返す。
 * 先頭と末尾の窓が一致しない・ファイルが縮んだ・差し替えられたときは null（全部読み直す）。
 * 窓の外側（中腹）だけ書き換えた細工は見抜けないが、transcript は追記だけなので割り切る。
 */
export async function readAppendedText(io, file, stat, prev) {
  if (!prev || typeof io.open !== 'function') return null;
  if (prev.ino !== stat.ino || prev.dev !== stat.dev || stat.size <= prev.size) return null;
  let handle;
  try { handle = await io.open(file, 'r'); } catch { return null; }
  try {
    if (prev.head?.length) {
      const head = Buffer.alloc(prev.head.length);
      const got = await handle.read(head, 0, head.length, 0);
      if (got.bytesRead !== head.length || !head.equals(prev.head)) return null;
    }
    const chunk = Buffer.alloc(stat.size - prev.windowStart);
    const got = await handle.read(chunk, 0, chunk.length, prev.windowStart);
    if (got.bytesRead !== chunk.length) return null;
    if (!chunk.subarray(0, prev.window.length).equals(prev.window)) return null;
    if (!prev.digest) return { chunk };

    // Search must also detect changes between the head and tail windows.
    const hash = createHash('sha256');
    const buffer = Buffer.alloc(256 * 1024);
    for (let offset = 0; offset < prev.windowStart;) {
      const size = Math.min(buffer.length, prev.windowStart - offset);
      const { bytesRead } = await handle.read(buffer, 0, size, offset);
      if (bytesRead !== size) return null;
      hash.update(buffer.subarray(0, size));
      offset += size;
    }
    hash.update(chunk.subarray(0, prev.size - prev.windowStart));
    if (hash.copy().digest('hex') !== prev.digest || stamp(await handle.stat()) !== stamp(stat)) return null;
    hash.update(chunk.subarray(prev.size - prev.windowStart));
    return { chunk, digest: hash.digest('hex') };
  } finally {
    await handle.close().catch(() => {});
  }
}

/**
 * 全部読みの結果（ファイル全体の Buffer）から、次の追記読みに使う記録を作る。
 * tail は書きかけの末尾の行（'' = 改行で終わっている）。window は tail を含む末尾の窓。
 * subarray は本体を掴むので Buffer.from で写して持つ。
 */
export function trackTail(buf) {
  const nl = buf.lastIndexOf(0x0a);
  const tailStart = nl < 0 ? 0 : nl + 1;
  const windowStart = Math.max(0, tailStart - APPEND_WINDOW);
  return { tail: buf.toString('utf8', tailStart), tailStart,
    windowStart, window: Buffer.from(buf.subarray(windowStart)) };
}

/** 先頭の照合窓。 */
export function trackHead(buf) {
  return buf.length ? Buffer.from(buf.subarray(0, APPEND_WINDOW)) : null;
}

/** 追記読みのあとの記録を、読んだ chunk（前回の windowStart から末尾）から作る。 */
export function trackTailAfterAppend(prev, size, chunk, tail) {
  const tailStart = size - Buffer.byteLength(tail, 'utf8');
  const windowStart = Math.max(0, tailStart - APPEND_WINDOW);
  return { tail, tailStart, windowStart, window: Buffer.from(chunk.subarray(windowStart - prev.windowStart)) };
}

/**
 * 追記分（ファイルの offset = 前回の tailStart から末尾までのバイト列。旧 tail + 追加分）を parser へ流す。
 * 行にできなかった末尾を取り消して組み立て直す。JSON として読めていた末尾が変わったときは false（全部読み直し）。
 */
export function feedAppended(parser, bytes, offset) {
  let at = 0;
  if (parser.tailParsed) {
    const nl = bytes.indexOf(0x0a);
    const first = nl < 0 ? bytes.toString('utf8') : bytes.toString('utf8', 0, nl);
    if (first !== parser.tail) return false;
    if (nl < 0) return true;   // 実質到達不能（追記バイトが無いと size は増えない）
    at = nl + 1;
  } else {
    parser.unfeedTail();
  }
  for (;;) {
    const nl = bytes.indexOf(0x0a, at);
    if (nl < 0) { parser.feedTail(bytes.toString('utf8', at), offset + at, bytes.length - at); return true; }
    parser.feed(bytes.toString('utf8', at, nl), offset + at, nl - at);
    at = nl + 1;
  }
}

/**
 * Buffer 全体を行に切って parser へ流す。sliceMs ごとにいったんイベントループへ返すので、
 * 初めて開く大きい transcript の全部読みでサーバー全体を長く止めない。
 * offsets=true のとき行のバイト位置を feed / feedTail へ渡す（蒸留と読み直しに使う）。
 * 区切りで待っているあいだにファイルが変わっても、呼び出し側が末尾の stamp 照合で掴み直す。
 */
export async function feedBufferLines(parser, buf, { offsets = true, sliceMs = TRANSCRIPT_PARSE_SLICE_MS } = {}) {
  let sliceStart = performance.now();
  for (let at = 0; at <= buf.length;) {
    const end = buf.indexOf(0x0a, at);
    if (end < 0) {
      const line = buf.toString('utf8', at);
      offsets ? parser.feedTail(line, at, buf.length - at) : parser.feedTail(line);
      break;
    }
    const line = buf.toString('utf8', at, end);
    offsets ? parser.feed(line, at, end - at) : parser.feed(line);
    at = end + 1;
    if (performance.now() - sliceStart >= sliceMs) {
      await new Promise(resolve => setImmediate(resolve));
      sliceStart = performance.now();
    }
  }
}

/**
 * ファイルを chunk ごとに読んで行へ流す（掃き出し用。ファイル全体を 1 つの Buffer にしない）。
 * 数百 MB の transcript でも、同時に持つのは chunk と改行がまだ来ていない行の分だけ。
 * 行の切り方・feedTail の渡し方・バイト位置は feedBufferLines と同じ（偏りが出ないよう、同じ版の行を同じ解釈にする）。
 */
export async function feedFileLines(parser, io, file, { offsets = true, sliceMs = TRANSCRIPT_PARSE_SLICE_MS, chunkBytes = TRANSCRIPT_STREAM_CHUNK_BYTES } = {}) {
  const handle = await io.open(file, 'r');
  try {
    const chunk = Buffer.alloc(chunkBytes);
    let parts = [];         // 改行がまだ来ていない行の前半（chunk をまたぐ行）
    let partsBytes = 0;
    let lineAt = 0;         // いま組み立てている行の、ファイルの中のバイト位置
    let pos = 0;
    let sliceStart = performance.now();
    for (;;) {
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, pos);
      if (!bytesRead) break;
      const got = chunk.subarray(0, bytesRead);
      let at = 0;
      for (;;) {
        const end = got.indexOf(0x0a, at);
        if (end < 0) break;
        const head = parts.length ? Buffer.concat([...parts, got.subarray(at, end)]) : got.subarray(at, end);
        const bytes = partsBytes + (end - at);
        parts = []; partsBytes = 0;
        const line = head.toString('utf8');
        offsets ? parser.feed(line, lineAt, bytes) : parser.feed(line);
        lineAt += bytes + 1;
        at = end + 1;
        if (performance.now() - sliceStart >= sliceMs) {
          await new Promise(resolve => setImmediate(resolve));
          sliceStart = performance.now();
        }
      }
      if (at < got.length) { parts.push(Buffer.from(got.subarray(at))); partsBytes += got.length - at; }
      pos += bytesRead;
    }
    const line = parts.length ? Buffer.concat(parts).toString('utf8') : '';
    offsets ? parser.feedTail(line, lineAt, partsBytes) : parser.feedTail(line);
  } finally {
    await handle.close().catch(() => {});
  }
}

/**
 * selectMessages（SDK）が蒸留した message をそのまま返してきた分を、行のバイト位置から読み直して
 * 本物の message に戻す。戻した行のバイト数を返し、読めない・別の版に差し替わったときは -1
 * （呼び出し側はこの版をキャッシュせず、必要なら全部読み直す）。
 */
// 一度に読み直す行の数。圧縮の前の返答も返すようになって（stitchCompactions）数百行を戻すので、1 行ずつ待たずにまとめて読む
const HYDRATE_PARALLEL = 16;
/**
 * done（蒸留した message -> { message, len }。解析器ごとの WeakMap）を渡すと、戻した行を覚え、次の選び直しでは読み直さない
 * （ターンの終わりごとに transcript が伸びて選び直すとき、変わらない数百行を毎回ディスクから読み直さないため。
 * 解析器を作り直す＝全部読み直しのときは WeakMap も新しくなる）。返す値は、戻した行のバイト数（覚えていた分も含む）
 */
export async function hydrateSlim(io, file, messages, slimIndex, done = null) {
  if (!slimIndex?.size || !Array.isArray(messages)) return 0;
  const need = [];
  let bytes = 0;
  for (const m of messages) {
    const slim = m?.message;
    const pos = slimIndex.get(slim);
    if (!pos) continue;
    const kept = done?.get(slim);
    if (kept && kept.uuid === m.uuid) { m.message = kept.message; bytes += kept.len; continue; }
    need.push([m, pos, slim]);
  }
  if (!need.length) return bytes;
  if (typeof io.open !== 'function') return -1;
  let handle;
  try { handle = await io.open(file, 'r'); } catch { return -1; }
  try {
    const readOne = async ([m, pos, slim]) => {
      const buf = Buffer.alloc(pos.len);
      const got = await handle.read(buf, 0, pos.len, pos.offset);
      if (got.bytesRead !== pos.len) return null;
      let row;
      try { row = JSON.parse(buf.toString('utf8')); } catch { return null; }
      if (row?.uuid !== m.uuid || typeof row?.message !== 'object' || row.message === null) return null;
      return { m, slim, message: row.message, len: pos.len, uuid: m.uuid };
    };
    for (let i = 0; i < need.length; i += HYDRATE_PARALLEL) {
      const read = await Promise.all(need.slice(i, i + HYDRATE_PARALLEL).map(readOne));
      if (read.includes(null)) return -1;
      for (const { m, slim, message, len, uuid } of read) {
        m.message = message;
        done?.set(slim, { message, len, uuid });
        bytes += len;
      }
    }
    return bytes;
  } finally {
    await handle.close().catch(() => {});
  }
}

/**
 * 返す履歴に蒸留した形（message・ブロックの SLIM_MARK）が残っていたら true。
 * hydrate は「SDK が返した message が蒸留したオブジェクトそのもの」のときだけ戻せるので、
 * SDK が行や message を組み直す版では印が残る → その版は蒸留なしで読み直す（安全網）。
 */
export function slimLeak(entries) {
  if (!Array.isArray(entries)) return false;
  for (const m of entries) {
    const msg = m?.message;
    if (msg && typeof msg === 'object') {
      if (msg[SLIM_MARK]) return true;
      if (Array.isArray(msg.content)) for (const b of msg.content) {
        if (b && typeof b === 'object' && b[SLIM_MARK]) return true;
      }
    }
  }
  return false;
}

/**
 * 圧縮の区切り（compact_boundary）をまたいで親をつなぎ直す。
 * SDK は、区切りの行（parentUuid が null）で鎖を終わらせ、圧縮の前の発言を返さない。長い 1 ターンの途中で自動圧縮が起きると、
 * その前の返答は Pleiad の記録に写される前に読めなくなり、transcript が消える（cleanupPeriodDays）と二度と戻らない。
 * 区切りの行は、圧縮の直前の行を logicalParentUuid に持つ。これを親に付け替え、SDK が保存分を付け替える印（preservedMessages・preservedSegment）は外す
 * （印があると、SDK が要約の前後を並べ替える）。直前の行が transcript に無い・区切りより後ろの行のときは触らない（今までの読み方のまま）。
 * 巻き戻しで捨てた枝は親の鎖に載らないので、つなぎ直しても戻ってこない。
 */
export function stitchCompactions(entries) {
  if (!Array.isArray(entries)) return entries;
  let index = null;
  return entries.map((row, i) => {
    if (row?.type !== 'system' || row.subtype !== 'compact_boundary' || !row.logicalParentUuid) return row;
    if (!index) {
      index = new Map();
      entries.forEach((r, j) => { if (r?.uuid && !index.has(r.uuid)) index.set(r.uuid, j); });
    }
    if (!(index.get(row.logicalParentUuid) < i)) return row;
    const { preservedMessages, preservedSegment, ...meta } = row.compactMetadata ?? {};
    return { ...row, parentUuid: row.logicalParentUuid, compactMetadata: meta };
  });
}

/** キャッシュする上限は「保持するメモリ」（蒸留した行＋戻した message の見積もりバイト数）。本文は保持しない。 */
export function createTranscriptReader({ projects, selectMessages, onUnreadable = async () => {},
  onSlimLeak = async () => {},
  io = fs, maxBytes = TRANSCRIPT_CACHE_BYTES, maxEntries = TRANSCRIPT_CACHE_ENTRIES,
  sliceMs = TRANSCRIPT_PARSE_SLICE_MS, verifyAppend = false, bulk = false }) {
  // bulk: 掃き出し用。何も保持せず（キャッシュしない）、ファイルを chunk で読む。ほかの読み（開く・検索）のキャッシュを押し出さない
  if (bulk) maxEntries = 0;
  const files = new Map(), recent = new Map(), pending = new Map(), busy = new Map();
  let bytes = 0;
  const discard = file => {
    const old = recent.get(file);
    if (old) { bytes -= old.bytes; recent.delete(file); }
  };
  async function locate(root, id) {
    const key = path.join(root, id);
    const known = files.get(key);
    if (known) {
      try { return { file: known, stat: await io.stat(known) }; }
      catch { files.delete(key); discard(known); }
    }
    for (const dir of await io.readdir(root)) {
      const file = path.join(root, dir, `${id}.jsonl`);
      try {
        const stat = await io.stat(file);
        files.set(key, file);
        if (files.size > 128) files.delete(files.keys().next().value);
        return { file, stat };
      } catch (error) {
        if (error?.code !== 'ENOENT' && error?.code !== 'ENOTDIR') await onUnreadable();
      }
    }
    return null;
  }
  // 同じファイルの読みは直列にする。差分の追記状態を並行に触ると行の順が壊れる
  const enqueue = (file, work) => {
    const prev = busy.get(file) ?? Promise.resolve();
    const run = prev.then(work, work);
    const marker = run.catch(() => {});
    busy.set(file, marker);
    marker.finally(() => { if (busy.get(file) === marker) busy.delete(file); });
    return run;
  };
  return async function read(sessionId, timing) {
    if (!/^[A-Za-z0-9_-]+$/.test(String(sessionId ?? ''))) return null;
    let file;
    try {
      const found = await locate(projects(), sessionId);
      if (!found) return null;
      file = found.file;
      const version = stamp(found.stat);
      const cached = recent.get(file);
      if (cached?.stamp === version) {
        recent.delete(file); recent.set(file, cached);
        return cached.value;
      }
      const key = `${file}:${version}`;
      if (pending.has(key)) return await pending.get(key);
      const work = enqueue(file, async () => {
        const started = performance.now();
        const stat = await io.stat(file);
        const version = stamp(stat);
        const cached = recent.get(file);
        if (cached?.stamp === version) return cached.value;

        // offsets=true: 大きい行は蒸留して保持し、返す分だけ読み直す。false: 全部の行を保持（安全網）
        const parseWhole = async (offsets) => {
          if (bulk && typeof io.open === 'function') {
            const p = createSessionParser();
            await feedFileLines(p, io, file, { offsets, sliceMs });
            timing?.('transcript.extras', performance.now() - started);
            return { parser: p, tracked: null, head: null, digest: null };
          }
          const buf = await io.readFile(file);
          timing?.('transcript.read', performance.now() - started);
          const parsing = performance.now();
          const p = createSessionParser();
          await feedBufferLines(p, buf, { offsets, sliceMs });
          timing?.('transcript.extras', performance.now() - parsing);
          const digest = verifyAppend ? createHash('sha256').update(buf).digest('hex') : null;
          return { parser: p, tracked: trackTail(buf), head: trackHead(buf), digest };
        };

        let parser, tracked, head, digest;
        const delta = await readAppendedText(io, file, stat, cached);
        if (delta && feedAppended(cached.parser,
            delta.chunk.subarray(cached.tailStart - cached.windowStart), cached.tailStart)) {
          parser = cached.parser;
          tracked = trackTailAfterAppend(cached, stat.size, delta.chunk, parser.tail);
          head = cached.head;
          digest = delta.digest;
        } else {
          // 追記ではない・途中が書き換わった・解釈済みの末尾が化けた → 全部読み直し
          discard(file);
          ({ parser, tracked, head, digest } = await parseWhole(true));
        }
        const { entries, ...extras } = parser.finish();
        const selecting = performance.now();
        // SDK が無い場合も、圧縮の印は transcript だけで読める。失敗した履歴は保持しない。
        // 圧縮の区切りが追記されると SDK が返す履歴（圧縮前を読み飛ばす）が変わるので、差分では済ませず毎回選び直す
        const messages = await selectMessages(sessionId, entries.slice()).catch(() => null);
        timing?.('transcript.sdk', performance.now() - selecting);
        const hydrating = performance.now();
        const hydrated = messages === null ? 0 : await hydrateSlim(io, file, messages, parser.slimIndex, parser.hydrated ??= new WeakMap());
        timing?.('transcript.hydrate', performance.now() - hydrating);
        if (hydrated < 0) { discard(file); return null; }   // 読み直し中に差し替わった → 読めなかった扱い
        if (messages !== null && slimLeak(messages)) {
          // SDK が行や message を組み直して蒸留形が返り値に残った → 蒸留せず全部読み直して返す。記録には載せない
          discard(file);
          await onSlimLeak(extras.version);
          const whole = await parseWhole(false);
          const { entries: wholeEntries, ...wholeExtras } = whole.parser.finish();
          const wholeMessages = await selectMessages(sessionId, wholeEntries.slice()).catch(() => null);
          return { ...wholeExtras, entries: wholeMessages };
        }
        const value = { ...extras, entries: messages };
        // 読みながら追記・置換された版を次の要求へ持ち越さない。
        // 保持量の見積もり: 蒸留した行（kept）＋読み直して戻した message のバイト数
        const est = parser.kept + hydrated;
        if (messages !== null && stamp(await io.stat(file)) === version && est <= maxBytes && maxEntries > 0) {
          discard(file);
          while (recent.size && (recent.size >= maxEntries || bytes + est > maxBytes)) discard(recent.keys().next().value);
          recent.set(file, { stamp: version, bytes: est, size: stat.size, ino: stat.ino, dev: stat.dev,
            head, digest, ...tracked, parser, value });
          bytes += est;
        } else if (cached && cached.parser === parser) {
          // 進めた parser を記録に載せないまま残すと、次の差分の基準（tail・窓）が実態とずれる → 捨てる
          discard(file);
        }
        return value;
      });
      pending.set(key, work);
      try { return await work; } finally { pending.delete(key); }
    } catch {
      if (file) { discard(file); await onUnreadable(); }
      return null;
    }
  };
}
