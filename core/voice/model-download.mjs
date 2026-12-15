// 音声モデルのファイルを、決まった出どころから取り、sha256 を確かめてからデータの場所に置く共通の部品。
// 置くのは確かめが合ったファイルだけ。途中の .part は残さない。
// 置いてあるファイルは大きさだけ見て、読み込みに失敗したときだけ sha256 を確かめ直す。
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

const PROGRESS_EVERY_MS = 1000;   // 進み具合を知らせる間隔の下限（1 秒に 1 回まで）
const STALL_LIMIT_MS = 60_000;   // 取得の全体の上限は置かない（遅い回線でも進んでいれば続ける）。データがこの間届かなければ止める

export function modelFilesPresent(dir, files) {
  return files.every(file => {
    const stat = fs.statSync(path.join(dir, file.file), { throwIfNoEntry: false });
    return stat?.isFile() && stat.size === file.bytes;
  });
}

/** ファイルの sha256（16 進） */
async function fileDigest(file) {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

/** 内容の違うファイルだけ消し、取り直しは次の準備に任せる。 */
export async function removeCorruptModelFiles(dir, files) {
  let mismatch = false;
  for (const file of files) {
    const target = path.join(dir, file.file);
    try {
      if (await fileDigest(target) === file.sha256) continue;
      mismatch = true;
      fs.unlinkSync(target);
    } catch { /* 読めない・消せない場合も元の失敗を隠さず、残りを調べる */ }
  }
  return mismatch;
}

async function downloadOne({ dir, file, fetchImpl, stallMs, onBytes }) {
  const destination = path.join(dir, file.file);
  if (fs.existsSync(destination)) {
    if (fs.statSync(destination).size === file.bytes) return { destination, bytes: file.bytes, cached: true };
    fs.rmSync(destination, { force: true });   // 大きさが違う（途中で切れた・別の版）。取り直す
  }
  fs.mkdirSync(dir, { recursive: true });
  onBytes(0);   // 取り込みが要る（ここまで来たのは、置いてあるファイルが無いか大きさが違うとき）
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
        onBytes(Math.min(size, file.bytes));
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
 * onProgress({ percent, receivedBytes, totalBytes }) は、取り込みが要るときだけ呼ぶ（置いてあるファイルをそろえるだけなら 1 回も呼ばない）。
 * 最初の 1 回（0%）のあとは、整数の % が進み、かつ前から progressEveryMs 以上たったときだけ呼ぶ（1 秒に 1 回・1% ごとまで）。
 * @param {{ dir: string, download?: boolean, files: { file: string, url: string, sha256: string, bytes: number }[], fetch?: typeof fetch, log?: Function, stallMs?: number, onProgress?: Function, progressEveryMs?: number }} d
 * @returns {Promise<string>} モデルのディレクトリ
 */
export async function ensureModelFiles({ dir, files, download = true, fetch: fetchImpl = globalThis.fetch, log = () => {}, stallMs = STALL_LIMIT_MS, onProgress = null, progressEveryMs = PROGRESS_EVERY_MS }) {
  if (!download) {
    if (!modelFilesPresent(dir, files)) throw new Error('Missing bundled voice model');
    return dir;
  }
  const started = Date.now();
  const totalBytes = files.reduce((sum, file) => sum + file.bytes, 0);
  let bytes = 0, downloaded = 0, doneBytes = 0, shownPercent = -1, shownAt = 0;
  const report = (receivedBytes) => {
    if (!onProgress) return;
    const percent = totalBytes > 0 ? Math.min(100, Math.floor((receivedBytes / totalBytes) * 100)) : 0;
    const at = Date.now();
    if (shownPercent >= 0 && (percent <= shownPercent || at - shownAt < progressEveryMs)) return;
    shownPercent = percent; shownAt = at;
    onProgress({ percent, receivedBytes, totalBytes });
  };
  for (const file of files) {
    const one = await downloadOne({ dir, file, fetchImpl, stallMs, onBytes: (received) => report(doneBytes + received) });
    bytes += one.bytes;
    doneBytes += file.bytes;
    if (!one.cached) downloaded++;
  }
  if (downloaded) log('voice.model_ready', { files: files.length, bytes, ms: Date.now() - started });
  return dir;
}
