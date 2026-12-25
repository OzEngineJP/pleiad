// 可視化の束。visualize{"path":…} が指す HTML と、同じフォルダーの下のファイルを、
// 内容のハッシュで <データ置き場>/viz-blobs/<sha256> に 1 ファイルずつ書く（書いたら変えない）。
// 束の目録（相対パス → sha256）も同じ置き場に、目録そのものの sha256 の名前で置く。この名前が束のハッシュで、
// 隔離の origin は /viz/<束のハッシュ>/<相対パス> で目録を引いて配る（core/isolated-routes.mjs）。
// 束の一覧は可視化の記録の行（core/history.mjs）が持つ。記録から消えた束のファイルは起動時の片付け（sweepVizBlobs）で消す。
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { readConversationText } from './conversation-file.mjs';
import { inspectFile, readBounded } from './file-preview.mjs';
import { PRESENT_MAX_BYTES } from './present-file.mjs';

export const BLOB_DIR = 'viz-blobs';
/** 起動の片付けを続けてしない間隔。片付けは記録のファイルを全部読むので、起動のたびにはしない（記録が増えるほど重くなる） */
export const SWEEP_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;
// 片付けを終えた時刻（ミリ秒）を書く印。束の置き場に置く（名前が束でも一時ファイルでもないので、片付けは消さない）
const SWEPT_MARK = '.swept';
/** 束の上限（2026-11-06 の追加の決定）。どれかを超えたら HTML だけの束にする */
export const BUNDLE_LIMITS = Object.freeze({ files: 200, bytes: 32 * 1024 * 1024, file: 8 * 1024 * 1024 });
// 中を見るフォルダーの数の上限（ファイルの無い深いフォルダーで歩き続けないため）
const MAX_DIRS = 2000;
const HASH = /^[0-9a-f]{64}$/;

export const blobDir = dataDir => path.join(dataDir, BLOB_DIR);
const sha256 = data => crypto.createHash('sha256').update(data).digest('hex');
export const isHash = value => typeof value === 'string' && HASH.test(value);

/** 束の中から外す名前（ドットで始まるもの・node_modules） */
export const skippedName = name => name.startsWith('.') || name.toLowerCase() === 'node_modules';

/** 目録の文字列。キーを並べて、同じ中身なら同じ文字列（同じハッシュ）になるようにする */
export function manifestText(files) {
  const sorted = Object.fromEntries(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  return JSON.stringify({ v: 1, files: sorted });
}

/** 中身を書く。同じ名前があれば書かずに時刻だけ進める（片付けの猶予の内に入れる）。一時ファイルに書いてから名前を変える */
async function writeBlob(dir, hash, body) {
  const file = path.join(dir, hash);
  const now = new Date();
  if (await fs.utimes(file, now, now).then(() => true, () => false)) return;
  const temp = path.join(dir, `${hash}.${crypto.randomBytes(6).toString('hex')}.tmp`);
  await fs.writeFile(temp, body, { flag: 'wx' });
  try {
    await fs.rename(temp, file);
  } catch (error) {
    // 同じ中身を別の書き手が先に置いた（Windows は置き換えを断ることがある）
    await fs.rm(temp, { force: true }).catch(() => {});
    if (!(await fs.stat(file).then(s => s.isFile(), () => false))) throw error;
  }
}

/** 目録の中身（{ 相対パス: { sha256, size, body } }）から束を書き、記録の行に持つ形を返す。body の無いもの（写し終えた入口）は書かない */
async function writeBundle(dataDir, entries, { entry, htmlOnly, reason }) {
  const dir = blobDir(dataDir);
  await fs.mkdir(dir, { recursive: true });
  const files = Object.fromEntries(Object.entries(entries).map(([rel, file]) => [rel, file.sha256]));
  const manifest = manifestText(files);
  const hash = sha256(manifest);
  for (const file of Object.values(entries)) if (file.body) await writeBlob(dir, file.sha256, file.body);
  await writeBlob(dir, hash, manifest);
  return {
    hash, entry, htmlOnly,
    ...(reason ? { reason } : {}),
    files: Object.entries(entries).map(([rel, file]) => ({ path: rel, sha256: file.sha256, size: file.size }))
      .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)),
  };
}

/** 束の入口の名前。HTML の名前に使えない文字（パスの区切り・制御文字）が来たら index.html にする */
export function entryName(file) {
  const base = String(file ?? '').split(/[\\/]/).pop() ?? '';
  return base && !skippedName(base) && /\.html?$/i.test(base) && !/[\u0000-\u001f]/.test(base) ? base : 'index.html';
}

/**
 * HTML だけの束（上限を超えたとき・前の版の記録）。reason: too-many-files | too-large | file-too-large | legacy | unreadable
 * 入口は body（文字・Buffer）か、写し終えた stored（core/present-file.mjs の storeOriginal の返り { sha256, size }）
 */
export async function htmlOnlyBundle(dataDir, { entry, body, stored = null, reason }) {
  if (stored) return writeBundle(dataDir, { [entry]: { sha256: stored.sha256, size: stored.size, body: null } }, { entry, htmlOnly: true, reason });
  const buffer = Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8');
  return writeBundle(dataDir, { [entry]: { sha256: sha256(buffer), size: buffer.length, body: buffer } }, { entry, htmlOnly: true, reason });
}

/** フォルダーの下を歩いて、束に入れるファイル（相対パス・実体）を集める。上限を超えたら理由を返す。skip（入口）は数えない */
async function walk(root, limits, skip = null) {
  const found = [];
  let bytes = 0, dirs = 0;
  const queue = [''];
  while (queue.length) {
    const relDir = queue.shift();
    if (++dirs > MAX_DIRS) return { reason: 'too-many-files' };
    let names;
    try { names = await fs.readdir(path.join(root, relDir), { withFileTypes: true }); }
    catch { continue; }
    names.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const dirent of names) {
      if (skippedName(dirent.name)) continue;
      // シンボリックリンクとジャンクションはたどらない（フォルダーの外を指せる）
      if (dirent.isSymbolicLink()) continue;
      const rel = relDir ? `${relDir}/${dirent.name}` : dirent.name;
      if (dirent.isDirectory()) { queue.push(rel); continue; }
      if (!dirent.isFile() || rel === skip) continue;
      const stat = await fs.stat(path.join(root, rel)).catch(() => null);
      if (!stat) continue;
      if (stat.size > limits.file) return { reason: 'file-too-large' };
      bytes += stat.size;
      found.push({ rel, size: stat.size });
      if (found.length > limits.files) return { reason: 'too-many-files' };
      if (bytes > limits.bytes) return { reason: 'too-large' };
    }
  }
  return { found };
}

const insideRoot = (root, file) => {
  const a = process.platform === 'win32' ? root.toLowerCase() : root, b = process.platform === 'win32' ? file.toLowerCase() : file;
  const rel = path.relative(a, b);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
};

/**
 * 可視化の束を集めて書く。file は visualize の参照が指す HTML、stored はその入口を写した原本
 * （prepareVisualization が core/present-file.mjs の storeOriginal で写したもの { sha256, size }。入口は読み直さない）。
 * 入口は 500 MB まで置ける。同じフォルダーの下の関連ファイルの自動の収集は、今までの上限（limits。入口は数えない）のまま。
 * 入口と関連ファイルの合計が total を超えたら HTML だけの束（too-large）。
 * 1 つずつ の検査（inspectFile）をかけ、通らないファイルは束に入れない。
 */
export async function collectBundle(file, access, { dataDir, stored, limits = BUNDLE_LIMITS, total = PRESENT_MAX_BYTES }) {
  const { file: real } = await inspectFile(file, access);
  const root = path.dirname(real);
  const entry = entryName(real);
  const walked = await walk(root, limits, entry);
  const related = walked.found?.reduce((sum, item) => sum + item.size, 0) ?? 0;
  const reason = walked.reason ?? (stored.size + related > total ? 'too-large' : null);
  if (reason) return htmlOnlyBundle(dataDir, { entry, stored, reason });
  const entries = { [entry]: { sha256: stored.sha256, size: stored.size, body: null } };
  for (const { rel } of walked.found) {
    try {
      const checked = await inspectFile(path.join(root, ...rel.split('/')), access);
      if (!checked.stat.isFile() || !insideRoot(root, checked.file)) continue;
      const data = await readBounded(checked.file, limits.file);
      entries[rel] = { sha256: sha256(data), size: data.length, body: data };
    } catch { /* 読めないもの・守られた置き場のものは入れない */ }
  }
  return writeBundle(dataDir, entries, { entry, htmlOnly: false });
}

/**
 * 目録の大きさの上限。目録は 201 件 × パス 1,024 字ほどで収まる。同じ置き場の大きい原本（500 MB まで）を目録と取り違えて丸ごと読まない
 */
const MANIFEST_MAX_BYTES = 1024 * 1024;

/**
 * 束の目録（{ 相対パス: sha256 }）。名前と中身のハッシュが合わない・目録の形でない・目録より大きいものは null。
 * strict: 読めなかった（無い以外の失敗）ときは null でなく 'unreadable'（片付けが消すのを見送る）
 */
export async function readManifest(dataDir, hash, { strict = false } = {}) {
  if (!isHash(hash)) return null;
  const file = path.join(blobDir(dataDir), hash);
  let raw;
  try {
    const stat = await fs.stat(file);
    if (!stat.isFile() || stat.size > MANIFEST_MAX_BYTES) return null;
    raw = await fs.readFile(file);
  } catch (error) { return strict && error.code !== 'ENOENT' ? 'unreadable' : null; }
  if (sha256(raw) !== hash) return null;
  try {
    const parsed = JSON.parse(raw.toString('utf8'));
    return parsed?.v === 1 && parsed.files && typeof parsed.files === 'object' ? parsed.files : null;
  } catch { return null; }
}

/** 束の中の 1 ファイルの実体のパス（中身の名前）。無ければ null */
export function blobPath(dataDir, hash) {
  return isHash(hash) ? path.join(blobDir(dataDir), hash) : null;
}

/** 記録の行の束の形を確かめて、決まった項目だけ残す（画面や前の版から来た形をそのまま書かない） */
export function cleanBundle(bundle) {
  if (!bundle || !isHash(bundle.hash) || typeof bundle.entry !== 'string' || !bundle.entry || bundle.entry.length > 1024) return null;
  const files = Array.isArray(bundle.files) ? bundle.files.slice(0, BUNDLE_LIMITS.files + 1)
    .filter(file => file && typeof file.path === 'string' && file.path.length <= 1024 && isHash(file.sha256))
    .map(file => ({ path: file.path, sha256: file.sha256, size: Number.isFinite(file.size) && file.size >= 0 ? file.size : 0 })) : [];
  return {
    hash: bundle.hash, entry: bundle.entry, htmlOnly: bundle.htmlOnly === true,
    ...(typeof bundle.reason === 'string' && /^[a-z-]{1,40}$/.test(bundle.reason) ? { reason: bundle.reason } : {}),
    files,
  };
}

/**
 * 記録の置き場（presents/*.jsonl・conversations/*.json）の中に書かれた sha256 のうち、置き場にある名前（present）だけを集める。
 * 読めなければ null（片付けをやめる）。
 * 集めるのは present の側の文字（match の切り出しではない）。切り出しは元のファイルの文字全体を指したまま残るので、
 * 全部の会話を読むと本文が丸ごとメモリに居座り、ヒープの上限で内部サーバーが落ちた（Issue #225）
 */
async function referencedHashes(dataDir, present) {
  const seen = new Set();
  for (const dir of ['presents', 'conversations']) {
    let names;
    try { names = await fs.readdir(path.join(dataDir, dir)); }
    catch (error) { if (error.code === 'ENOENT') continue; return null; }
    for (const name of names) {
      if (!/\.(jsonl|json)$/i.test(name)) continue;
      let text;
      const file = path.join(dataDir, dir, name);
      // 会話のファイルは圧縮してある。壊れたものが 1 つでもあれば、使っている図が分からないので片付けない
      try { text = dir === 'conversations' ? await readConversationText(file) : await fs.readFile(file, 'utf8'); }
      catch (error) { if (error.code === 'ENOENT') continue; return null; }
      for (const match of text.matchAll(/[0-9a-f]{64}/g)) { const name = present.get(match[0]); if (name) seen.add(name); }
      text = null;
      await new Promise(resolve => setImmediate(resolve));
    }
  }
  return seen;
}

/**
 * 起動時の片付け。記録のどこにも名前が出ない束の中身と、書きかけの一時ファイルを消す。
 * 猶予（graceMs）より新しいものは残す（無停止の更新で前のサーバーが書いた直後のもの・前の版の記録を読んで書き直したもの）。
 * 目録の中のファイルは、目録が残れば残す。
 * minIntervalMs（0 より大きいとき）: 前の片付けを終えてからこの間隔が経つまでは、記録を読まず何もしない（skipped: true）。
 * 片付けを終えたら時刻を印に書く。記録が読めずにやめたときは書かない（次の起動でやり直す）。印が読めない・書けないときは、毎回片付ける。
 */
export async function sweepVizBlobs({ dataDir, graceMs = 60 * 60 * 1000, now = Date.now, log = () => {}, minIntervalMs = 0 }) {
  const dir = blobDir(dataDir);
  let names;
  try { names = (await fs.readdir(dir)).filter(name => name !== SWEPT_MARK); }
  catch { return { removed: 0, kept: 0 }; }
  if (!names.length) return { removed: 0, kept: 0 };
  if (minIntervalMs > 0) {
    const last = Number(await fs.readFile(path.join(dir, SWEPT_MARK), 'utf8').catch(() => ''));
    // 時計が戻って印が未来になっていたら、続きの間隔を待たずに片付ける
    if (Number.isFinite(last) && last > 0 && now() - last >= 0 && now() - last < minIntervalMs) return { removed: 0, kept: names.length, skipped: true };
  }
  const present = new Map(names.filter(isHash).map(name => [name, name]));
  const referenced = await referencedHashes(dataDir, present);
  if (!referenced) { log('viz-blobs: sweep skipped (records unreadable)'); return { removed: 0, kept: names.length }; }
  // 記録が指す名前には、目録と、提示の原本（core/present-file.mjs。記録の file.sha256）がある。目録より大きいものは目録として読まない
  for (const hash of [...referenced]) {
    const files = await readManifest(dataDir, hash, { strict: true });
    if (files === 'unreadable') { log('viz-blobs: sweep skipped (manifest unreadable)'); return { removed: 0, kept: names.length }; }
    for (const sha of Object.values(files ?? {})) if (isHash(sha)) referenced.add(sha);
  }
  let removed = 0, kept = 0;
  for (const name of names) {
    const stat = await fs.stat(path.join(dir, name)).catch(() => null);
    if (!stat) continue;
    // 一時ファイル: 束の中身の書きかけ（<sha256>.<12 桁>.tmp）と、原本の写しかけ（copy.<12 桁>.tmp）
    const blob = isHash(name), temp = /^(?:[0-9a-f]{64}|copy)\.[0-9a-f]{12}\.tmp$/.test(name);
    if ((!blob && !temp) || (blob && referenced.has(name)) || now() - stat.mtimeMs < graceMs) { kept++; continue; }
    await fs.rm(path.join(dir, name), { force: true }).then(() => { removed++; }, () => { kept++; });
  }
  if (removed) log(`viz-blobs: removed ${removed} unreferenced`);
  if (minIntervalMs > 0) await fs.writeFile(path.join(dir, SWEPT_MARK), String(now())).catch(() => {});
  return { removed, kept };
}
