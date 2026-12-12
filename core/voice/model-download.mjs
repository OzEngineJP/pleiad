// 音声モデルのファイルを、決まった出どころから取り、sha256 を確かめてからデータの場所に置く共通の部品。
// 置くのは確かめが合ったファイルだけ。途中の .part は残さない。
// sha256 は取ったときに 1 回だけ確かめる。置いてあるファイルは大きさだけ見る（約 600 MB の読み直しを、聞き取りを始めるたびにしない）。
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

const STALL_LIMIT_MS = 60_000;   // 取得の全体の上限は置かない（遅い回線でも進んでいれば続ける）。データがこの間届かなければ止める

/** ファイルの sha256（16 進） */
export async function fileDigest(file) {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function downloadOne({ dir, file, fetchImpl, stallMs }) {
  const destination = path.join(dir, file.file);
  if (fs.existsSync(destination)) {
    if (fs.statSync(destination).size === file.bytes) return { destination, bytes: file.bytes, cached: true };
    fs.rmSync(destination, { force: true });   // 大きさが違う（途中で切れた・別の版）。取り直す
  }
  fs.mkdirSync(dir, { recursive: true });
  const pending = path.join(dir, `.${randomUUID()}.part`);
  const controller = new AbortController();
  let stall = null;
  const alive = () => { clearTimeout(stall); stall = setTimeout(() => controller.abort(Object.assign(new Error('model download stalled'), { code: 'download' })), stallMs); };   // wait: データが届くたびに掛け直す。stallMs 届かなければ止める
  try {
    alive();
    const response = await fetchImpl(file.url, { redirect: 'follow', signal: controller.signal });
    if (!response.ok || !response.body) throw Object.assign(new Error(`model download failed: ${response.status}`), { code: 'download' });
    const hash = createHash('sha256');
    const out = fs.createWriteStream(pending, { flags: 'wx' });
    let size = 0;
    try {
      for await (const chunk of response.body) {
        alive();
        size += chunk.length;
        if (size > file.bytes) throw Object.assign(new Error('model too large'), { code: 'download' });
        hash.update(chunk);
        if (!out.write(chunk)) await new Promise(resolve => out.once('drain', resolve));
      }
    } finally { await new Promise(resolve => out.end(resolve)); }
    if (size !== file.bytes) throw Object.assign(new Error('model size mismatch'), { code: 'download' });
    if (hash.digest('hex') !== file.sha256) throw Object.assign(new Error('model checksum mismatch'), { code: 'checksum' });
    fs.renameSync(pending, destination);
    return { destination, bytes: size, cached: false };
  } finally { clearTimeout(stall); fs.rmSync(pending, { force: true }); }
}

/**
 * 複数ファイルのモデルを 1 つずつ取り、全部の sha256 が合ったときだけ置く。
 * @param {{ dir: string, files: { file: string, url: string, sha256: string, bytes: number }[], fetch?: typeof fetch, log?: Function, stallMs?: number }} d
 * @returns {Promise<string>} モデルのディレクトリ
 */
export async function ensureModelFiles({ dir, files, fetch: fetchImpl = globalThis.fetch, log = () => {}, stallMs = STALL_LIMIT_MS }) {
  const started = Date.now();
  let bytes = 0, downloaded = 0;
  for (const file of files) {
    const one = await downloadOne({ dir, file, fetchImpl, stallMs });
    bytes += one.bytes;
    if (!one.cached) downloaded++;
  }
  if (downloaded) log('voice.model_ready', { files: files.length, bytes, ms: Date.now() - started });
  return dir;
}
