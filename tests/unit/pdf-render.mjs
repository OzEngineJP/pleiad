import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { startServer } from '../lib/server.mjs';
import { pdfFixtures } from '../lib/pdf-fixtures.mjs';
export const name = 'pdf-render';
export const title = 'PDF.js（pdfjs-dist）: 画面と同じ入口・設定で PDF を読み、ページ数・文字・フォント・画像を確かめる';

// 画面（web/file-preview.mjs・web/pages/media.mjs）は、配信した build/pdf.mjs を import し、worker・cmaps・standard_fonts・wasm を
// 同じ置き場から読む。ここでは同じ入口（build/pdf.mjs・GlobalWorkerOptions.workerSrc・getDocument の同じ引数）を Node で通す。
// canvas への描画（page.render）は、@napi-rs/canvas が入っていれば Node でも通して、画素が塗られたことまで確かめる（入らない環境では飛ばす）。
// 画面と同じ描画（ブラウザーの canvas・worker への描画の受け渡し）は Node では通らないので、実際の画面で確かめる（docs/dev-verification.md）。
const packageRoot = path.dirname(fileURLToPath(import.meta.resolve('pdfjs-dist/package.json')));
const assets = ['build/pdf.mjs', 'build/pdf.worker.mjs'];

const asUrl = (...parts) => pathToFileURL(path.join(packageRoot, ...parts)).href;
// Node の PDF.js は資源を fs で読むので、URL ではなく末尾に区切りのあるパス（ブラウザーでは画面が URL を渡す）
const folder = name => `${path.join(packageRoot, name)}/`;

// PDF.js の例外（BaseException）は、どこで投げても同じ（作った時の）スタックを持つので、メッセージを添えた Error にして返す
const explain = async (label, work) => {
  try { return await work(); } catch (error) { throw new Error(`${label}: ${error?.name ?? ''} ${error?.message ?? error}`, { cause: error }); }
};

// @napi-rs/canvas は pdfjs-dist の任意の依存（入らない環境では null）。pdfjs-dist 経由で解決する
const napi = (() => { try { return createRequire(path.join(packageRoot, 'package.json'))('@napi-rs/canvas'); } catch { return null; } })();

// 画面と同じ build/pdf.mjs・pdf.worker.mjs はブラウザー用で、新しいブラウザーにある機能を前提にする。Node 22・24 に無いものだけ、
// この試験の間だけ代役を置いて、終わったら戻す。
// ここに足す物が増える更新は、ブラウザーの対応の下限が上がったということなので、画面の対応の確認（docs/dev-verification.md）も見直す。
function installBrowserFeatures() {
  const restore = [];
  const put = (target, key, value) => {
    if (key in target) return;
    Object.defineProperty(target, key, { value, configurable: true, writable: true });
    restore.push(() => delete target[key]);
  };
  // 描画用の部品は、@napi-rs/canvas（pdfjs-dist の任意の依存）があればそれを使い、無ければ空の代役（描画の確認は飛ばす）
  put(globalThis, 'DOMMatrix', napi?.DOMMatrix ?? class DOMMatrix {});
  if (napi) { put(globalThis, 'Path2D', napi.Path2D); put(globalThis, 'ImageData', napi.ImageData); }
  put(Uint8Array.prototype, 'toHex', function toHex() { return Array.from(this, byte => byte.toString(16).padStart(2, '0')).join(''); });
  put(Uint8Array.prototype, 'toBase64', function toBase64() { return Buffer.from(this).toString('base64'); });
  put(Promise, 'try', function tryCall(action, ...args) { return new Promise(resolve => resolve(action(...args))); });
  put(Math, 'sumPrecise', values => { let sum = 0; for (const value of values) sum += value; return sum; });
  for (const Collection of [Map, WeakMap]) {
    put(Collection.prototype, 'getOrInsert', function getOrInsert(key, value) { if (!this.has(key)) this.set(key, value); return this.get(key); });
    put(Collection.prototype, 'getOrInsertComputed', function getOrInsertComputed(key, compute) { if (!this.has(key)) this.set(key, compute(key)); return this.get(key); });
  }
  put(Uint8Array, 'fromHex', string => new Uint8Array(Buffer.from(string, 'hex')));
  put(Uint8Array, 'fromBase64', string => new Uint8Array(Buffer.from(string, 'base64')));
  // PDF.js が読み込み時に globalThis へ足す物も、他の suite に残さない
  const before = new Set(Reflect.ownKeys(globalThis));
  return () => {
    for (const key of ['_pdfjsTestingUtils', 'pdfjsLib', 'pdfjsWorker']) if (!before.has(key)) delete globalThis[key];
    restore.forEach(undo => undo());
  };
}

export default async function(t) {
  const uninstall = installBrowserFeatures();
  try { await explain('PDF.js', () => run(t)); } finally { uninstall(); }
}

async function run(t) {
  const pdf = await import(asUrl('build', 'pdf.mjs'));
  pdf.GlobalWorkerOptions.workerSrc = asUrl('build', 'pdf.worker.mjs');
  const open = bytes => pdf.getDocument({ data: new Uint8Array(bytes), isEvalSupported: false,
    cMapUrl: folder('cmaps'), cMapPacked: true, standardFontDataUrl: folder('standard_fonts'), wasmUrl: folder('wasm') });
  const fixtures = pdfFixtures();
  const textOf = async page => (await page.getTextContent()).items.map(item => item.str).join(' ');
  const operators = async page => {
    const list = await page.getOperatorList();
    return list.fnArray.map(fn => Object.keys(pdf.OPS).find(key => pdf.OPS[key] === fn));
  };

  // 日本語: フォントを埋め込まない CID フォント。文字に直すのに cmaps（90ms-RKSJ-H・Adobe-Japan1-UCS2）が要る
  {
    const task = open(fixtures['japanese.pdf']);
    const doc = await task.promise;
    assert.equal(doc.numPages, 1);
    const page = await doc.getPage(1);
    assert.equal((await textOf(page)).replace(/\s+/g, ''), '日本語のテキスト');
    assert((await operators(page)).includes('showText'));
    await task.destroy();
    t.ok('日本語（cmaps が要る CID フォント）の文字を取り出せる', true);
  }

  // 複数ページ: ページ数・ページごとの文字。Helvetica は埋め込まないので、standard_fonts から読む
  {
    const task = open(fixtures['pages.pdf']);
    const doc = await task.promise;
    assert.equal(doc.numPages, 3);
    const texts = [];
    for (let number = 1; number <= doc.numPages; number++) {
      const page = await doc.getPage(number);
      texts.push(await textOf(page));
      assert((await operators(page)).includes('showText'));
      assert.equal(page.getViewport({ scale: 1 }).width, 300);
    }
    assert.deepEqual(texts.map(text => text.replace(/\s+/g, ' ').trim()), ['Page 1 of 3 alpha', 'Page 2 of 3 beta', 'Page 3 of 3 gamma']);
    await task.destroy();
    t.ok('複数ページのページ数・ページごとの文字・ページの大きさ・標準フォントの読み込み', true);
  }

  // 画像だけ: 文字は無く、画像の描画命令がある
  {
    const task = open(fixtures['image.pdf']);
    const doc = await task.promise;
    assert.equal(doc.numPages, 1);
    const page = await doc.getPage(1);
    assert.equal((await textOf(page)).trim(), '');
    assert((await operators(page)).includes('paintImageXObject'));
    await task.destroy();
    t.ok('画像だけの PDF は文字が空で、画像の描画命令が出る', true);
  }

  // 描画: canvasContext を渡す（画面の web/file-preview.mjs と同じ）。白地に描いて、画素が塗られたことを見る
  if (napi) {
    const painted = {};
    for (const file of Object.keys(fixtures)) {
      const task = open(fixtures[file]);
      const doc = await task.promise;
      const page = await doc.getPage(1);
      const viewport = page.getViewport({ scale: 1 });
      const canvas = napi.createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
      const context = canvas.getContext('2d');
      context.fillStyle = '#fff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: context, viewport }).promise;
      const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
      let inked = 0;
      for (let i = 0; i < data.length; i += 4) if (data[i] < 200 || data[i + 1] < 200 || data[i + 2] < 200) inked++;
      painted[file] = inked;
      await task.destroy();
    }
    // 日本語はフォントを埋め込まない（描くのは OS の日本語フォント）ので、フォントの無い CI では画素が 0 でもよい（描画が失敗せず終わることだけ見る）
    for (const [file, inked] of Object.entries(painted)) if (file !== 'japanese.pdf') assert(inked > 50, `${file}: 塗られた画素 ${inked}`);
    t.ok(`canvas への描画で画素が塗られる（${Object.entries(painted).map(([file, inked]) => `${file} ${inked}`).join('・')}）`, true);
  } else t.ok('描画の確認は @napi-rs/canvas が入らない環境のため飛ばした（画面で確かめる）', true);

  // 壊れた PDF は、読み込みの失敗として返る（画面はこの失敗を「開けない」の表示にする）
  {
    const task = open(Buffer.from('not a pdf'));
    await assert.rejects(task.promise, error => error?.name === 'InvalidPDFException');
    await task.destroy();
    t.ok('PDF でないデータは InvalidPDFException で断られる', true);
  }

  // 画面が読むファイルを、サーバーが全部配る（許可する形から外れた名前・足りない置き場が、更新で入っていないか）
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-pdf-render-'));
  const server = await startServer({ dataDir: path.join(scratch, 'data'), env: { AGENT_HOST_BACKENDS: 'fake' } });
  try {
    const origin = `http://127.0.0.1:${server.port}`, auth = { headers: { cookie: `agent_host_token=${server.token}` } };
    const wanted = [...assets];
    for (const folder of ['cmaps', 'standard_fonts', 'wasm']) {
      const files = (await fs.readdir(path.join(packageRoot, folder))).filter(file => !file.startsWith('LICENSE'));
      assert(files.length > 0, folder);
      wanted.push(...files.map(file => `${folder}/${file}`));
    }
    // 画面が実際に読むもの（日本語の cmaps・標準フォント・wasm）は、必ず入っている
    for (const needed of ['cmaps/90ms-RKSJ-H.bcmap', 'cmaps/Adobe-Japan1-UCS2.bcmap', 'standard_fonts/LiberationSans-Regular.ttf', 'wasm/openjpeg.wasm']) assert(wanted.includes(needed), needed);
    const failed = [];
    for (const file of wanted) {
      const response = await fetch(`${origin}/vendor/pdfjs/${file}`, auth);
      const body = Buffer.from(await response.arrayBuffer());
      const same = response.ok && body.equals(await fs.readFile(path.join(packageRoot, file)));
      if (!same) failed.push(`${file} ${response.status}`);
    }
    assert.deepEqual(failed, []);
    assert.equal((await fetch(`${origin}/vendor/pdfjs/build/pdf.mjs`)).status, 401);
    t.ok(`画面が読む ${wanted.length} 個の PDF.js の資源（build・cmaps・standard_fonts・wasm）が、認証つきでそのまま配られる`, true);
  } finally { await server.stop(); await fs.rm(scratch, { recursive: true, force: true }); }
}
