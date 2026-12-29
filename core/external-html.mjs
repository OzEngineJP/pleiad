// 「既定のブラウザーで開く」に渡す HTML を決める（core/server.mjs の openPath）。
// 文書として書かれた HTML は元のファイルのまま。断片は、会話の中と同じ包み（web/visualize-document.mjs）を付けた写しを
// <データ置き場>/external-html/<元のパスの要約>/<元の名前> に書いて、写しの方を開かせる。元のファイルは書き換えない。
//   - 隔離の origin の URL ではなくファイルを渡す: サーバーを止めた後も読み直せ、フォルダーを読める鍵を起動の引数や履歴に残さない
//   - OS の一時フォルダーには置かない: Linux の /tmp はほかの利用者と共有で、Microsoft Store 版の AppData は
//     ほかのアプリから見えない場所へ移される。データ置き場なら自分だけが読めるフォルダーを確実に作れる
//   - 同じファイルは同じ場所に書く: もう一度開けば、前に開いたタブの読み直しにも新しい中身が出る
//   - CSP は付けない: 元のファイルをそのまま開くのと同じ条件にする（外のブラウザーには読み込みを許す確認を出せない）
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { writeAtomic } from './atomic-file.mjs';
import { readBounded, TEXT_LIMIT } from './file-preview.mjs';
import { run } from './process.mjs';
import { isHtmlFragment, visualizationDocument } from '../web/visualize-document.mjs';

export const COPY_DIR = 'external-html';
/** 写しを残す長さ。最後に開いてからこれを過ぎたら片付ける */
export const COPY_KEEP_MS = 7 * 24 * 60 * 60 * 1000;
const COPY_NAME = /^[0-9a-f]{32}$/;
const BROWSER_QUERY_MS = 2000;

/**
 * 既定のブラウザーが snap 版か（Ubuntu の標準の Firefox など）。snap はホームの隠しフォルダーを読めず、写しを渡すと
 * 「ファイルが見つかりません」になるので、元のファイルを開く。snap の .desktop の名前は <snap>_<アプリ>.desktop
 */
async function snapBrowser(runImpl) {
  const { stdout } = await runImpl('xdg-settings', ['get', 'default-web-browser'], { timeoutMs: BROWSER_QUERY_MS });
  return /^[a-z0-9-]+_[a-z0-9-]+\.desktop$/i.test(String(stdout ?? '').trim());
}

/**
 * 既定のブラウザーに開かせるファイルのパスを返す。
 * 断片でない・UTF-8 でない・TEXT_LIMIT を超える（アプリ内のタブも包まない）・写しを書けないときは、元のファイルのまま。
 * @param {string} file 検査を通した HTML のファイルの実体のパス（core/file-preview.mjs の inspectFile）
 */
export async function externalHtml(file, { dataDir, platform = process.platform, runImpl = run, log = () => {} }) {
  try {
    const content = new TextDecoder('utf-8', { fatal: true }).decode(await readBounded(file, TEXT_LIMIT));
    if (!isHtmlFragment(content)) return file;
    if (platform === 'linux' && await snapBrowser(runImpl)) return file;
    const dir = path.join(path.resolve(dataDir), COPY_DIR, crypto.createHash('sha256').update(file).digest('hex').slice(0, 32));
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    const copy = path.join(dir, path.basename(file));
    const base = pathToFileURL(path.dirname(file) + path.sep).href;
    await writeAtomic(copy, visualizationDocument(content, { resize: false, meta: false, base }), { mode: 0o600 });
    return copy;
  } catch (error) {
    // パスは書かない
    log(`external-html: opened the original (${error?.code ?? error?.name})`);
    return file;
  }
}

/** 最後に開いてから COPY_KEEP_MS を過ぎた写しを消す（起動の少し後と 1 日ごと。core/storage-sweep.mjs） */
export async function sweepExternalHtml({ dataDir, now = Date.now }) {
  const root = path.join(dataDir, COPY_DIR);
  let removed = 0;
  for (const name of await fs.readdir(root).catch(() => [])) {
    if (!COPY_NAME.test(name)) continue;
    const dir = path.join(root, name);
    const stat = await fs.lstat(dir).catch(() => null);
    // フォルダーの時刻は、写しを置き換えるたびに進む
    if (!stat?.isDirectory() || now() - stat.mtimeMs <= COPY_KEEP_MS) continue;
    await fs.rm(dir, { recursive: true, force: true }).then(() => { removed++; }, () => {});
  }
  return { removed };
}
