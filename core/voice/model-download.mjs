// 音声モデルのファイルを、決まった出どころから取り、sha256 を確かめてからデータの場所に置く共通の部品。
// 置くのは確かめが合ったファイルだけ。途中の .part は残さない。
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

const DOWNLOAD_LIMIT_MS = 180_000;

/** ファイルの sha256（16 進） */
export async function fileDigest(file) {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function downloadOne({ dir, file, fetchImpl, downloadLimitMs }) {
  const destination = path.join(dir, file.file);
  if (fs.existsSync(destination)) {
    if (await fileDigest(destination) === file.sha256) return { destination, bytes: fs.statSync(destination).size, cached: true };
    fs.rmSync(destination, { force: true });   // 壊れている・別の版。取り直す
  }
  fs.mkdirSync(dir, { recursive: true });
  const pending = path.join(dir, `.${randomUUID()}.part`);
  try {
    const response = await fetchImpl(file.url, { redirect: 'follow', signal: AbortSignal.timeout(downloadLimitMs) });
    if (!response.ok || !response.body) throw Object.assign(new Error(`model download failed: ${response.status}`), { code: 'download' });
    const hash = createHash('sha256');
    const out = fs.createWriteStream(pending, { flags: 'wx' });
    let size = 0;
    try {
      for await (const chunk of response.body) {
        size += chunk.length;
        if (size > file.maxBytes) throw Object.assign(new Error('model too large'), { code: 'download' });
        hash.update(chunk);
        if (!out.write(chunk)) await new Promise(resolve => out.once('drain', resolve));
      }
    } finally { await new Promise(resolve => out.end(resolve)); }
    if (hash.digest('hex') !== file.sha256) throw Object.assign(new Error('model checksum mismatch'), { code: 'checksum' });
    fs.renameSync(pending, destination);
    return { destination, bytes: size, cached: false };
  } finally { fs.rmSync(pending, { force: true }); }
}

/**
 * 複数ファイルのモデルを 1 つずつ取り、全部の sha256 が合ったときだけ置く。
 * @param {{ dir: string, files: { file: string, url: string, sha256: string, maxBytes: number }[], fetch?: typeof fetch, log?: Function, downloadLimitMs?: number }} d
 * @returns {Promise<string>} モデルのディレクトリ
 */
export async function ensureModelFiles({ dir, files, fetch: fetchImpl = globalThis.fetch, log = () => {}, downloadLimitMs = DOWNLOAD_LIMIT_MS }) {
  const started = Date.now();
  let bytes = 0, downloaded = 0;
  for (const file of files) {
    const one = await downloadOne({ dir, file, fetchImpl, downloadLimitMs });
    bytes += one.bytes;
    if (!one.cached) downloaded++;
  }
  if (downloaded) log('voice.model_ready', { files: files.length, bytes, ms: Date.now() - started });
  return dir;
}
