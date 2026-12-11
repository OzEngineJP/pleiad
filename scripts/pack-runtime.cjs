// electron-builder の afterPack（scripts/after-pack.cjs から、pack-agent-browser.cjs の後に呼ばれる）。
// 無停止の更新の「版ごとの実行場所」（docs/specs/desktop.md）の材料を配布物に入れる:
//   - resources\runtime\node.exe        公式の Node（scripts/node-runtime.json の版・SHA-256 で固定。実行場所では pleiad-node.exe の名前で使う）
//   - resources\runtime\runtime.json    その Node と agent-browser の SHA-256・大きさ（main が実行場所へ写すときに突き合わせる）
//   - resources\app\manifest.json       resources\app のファイルごとの SHA-256・大きさ（desktop/runtime-manifest.cjs）
// Windows だけ。manifest は resources\app が出来上がった後（署名・Electron の fuse は resources\app のファイルを変えない）に作る。
// manifest は「インストールした後の木」と一致していなければならないので、動かさない OS・CPU の node-pty の prebuild と
// ほかの CPU の native パッケージ（sherpa-onnx-win-arm64 など）は先に外し（pruneOtherPrebuilds・pruneOtherCpuPackages）、
// それでも x64 の配布物に ARM64 の .exe・.dll が残っていれば止める（assertNoForeignArm64）。
const fs = require('node:fs');
const fsp = fs.promises;
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { pipeline } = require('node:stream/promises');
const { Readable } = require('node:stream');
const { buildManifest, MANIFEST_FILE } = require('../desktop/runtime-manifest.cjs');

const RUNTIME_SCHEMA = 1;
const CONFIG = path.join(__dirname, 'node-runtime.json');

/** ファイルの SHA-256 と大きさ（ストリームで読む。Node の exe は 90 MB 台） */
async function hashFile(file) {
  const hash = crypto.createHash('sha256');
  let size = 0;
  for await (const chunk of fs.createReadStream(file)) { hash.update(chunk); size += chunk.length; }
  return { sha256: hash.digest('hex'), size };
}

/** 取得元の既定: fetch で file へ書く（リダイレクトは fetch が追う） */
async function downloadTo(url, file) {
  const response = await fetch(url);
  if (!response.ok || !response.body) throw new Error(`download failed: ${url} (HTTP ${response.status})`);
  await pipeline(Readable.fromWeb(response.body), fs.createWriteStream(file));
}

/** 取得済みのファイルを置くキャッシュ（リリースの CI は actions/cache で PLEIAD_NODE_CACHE を引き継ぐ） */
const defaultCacheDir = () => process.env.PLEIAD_NODE_CACHE || path.join(os.homedir(), '.cache', 'pleiad', 'node-runtime');

/**
 * 公式の Node の exe を用意して、その場所を返す。キャッシュにあって SHA-256 が合えばそれを使い、無い・合わなければ取り直す。
 * 取ったものが固定の SHA-256 と合わなければ、置かずに失敗する（配布物に未確認の実行ファイルを入れない）
 */
async function ensureNodeExe(entry, { version, arch, cacheDir = defaultCacheDir(), download = downloadTo } = {}) {
  const file = path.join(cacheDir, `node-v${version}-win-${arch}.exe`);
  const check = async target => { try { const got = await hashFile(target); return got.sha256 === entry.sha256 && got.size === entry.size; } catch { return false; } };
  if (await check(file)) return file;
  await fsp.mkdir(cacheDir, { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    await download(entry.url, tmp);
    if (!await check(tmp)) {
      const got = await hashFile(tmp).catch(() => ({ sha256: '(unreadable)', size: -1 }));
      throw new Error(`Node ${version} (${arch}) does not match scripts/node-runtime.json: sha256 ${got.sha256} (expected ${entry.sha256}), size ${got.size} (expected ${entry.size})`);
    }
    await fsp.rename(tmp, file);
  } finally { await fsp.rm(tmp, { force: true }); }
  return file;
}

/**
 * node-pty の prebuilds は全 OS・CPU の分が入る。NSIS のインストーラーは、別 CPU（x64 の配布物の中の win32-arm64）の .exe・.dll を
 * 新しい 7-Zip の ARM64 フィルターで固め、インストーラーの古い展開器がそれを読めずに黙って落とす（インストール版にだけ無い。2026-10-06 の実機の確認で、
 * manifest と合わず実行場所を組めなかった）。この配布物で動かす win32-<arch> 以外の分は、動かさないので外す
 */
async function pruneOtherPrebuilds(appDir, arch) {
  const dir = path.join(appDir, 'node_modules', 'node-pty', 'prebuilds');
  let names;
  try { names = await fsp.readdir(dir); } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  const removed = names.filter(name => name !== `win32-${arch}`).sort();
  for (const name of removed) await fsp.rm(path.join(dir, name), { recursive: true, force: true });
  return removed;
}

/** Windows の CPU ごとの native パッケージの名前（koffi の @koromix/koffi-win32-arm64・sherpa-onnx-win-x64・@napi-rs/canvas-win32-x64-msvc など） */
const WIN_CPU_PACKAGE = /-win(?:32)?-(x64|arm64|ia32)(?:-msvc|-gnu)?$/;

/**
 * リリースの CI は x64 と arm64 の両方の配布物を同じ node_modules から作るので、ほかの CPU の native パッケージ（npm install --force で足した
 * @koromix/koffi-win32-arm64・sherpa-onnx-win-arm64）も入る。その CPU では読まないうえ、別 CPU の .dll は上の prebuild と同じ理由で NSIS が黙って落とし、
 * manifest と合わなくなる（2026-12-11。0.49.1-beta.7 から sherpa-onnx-win-arm64 の onnxruntime.dll など 3 つが無く、実行場所を組めなかった）。
 * node_modules の直下と @scope の直下で、名前が別の Windows の CPU を指すものを外す。戻り値は外したパッケージ名
 */
async function pruneOtherCpuPackages(appDir, arch) {
  const root = path.join(appDir, 'node_modules');
  const candidates = [];
  let names;
  try { names = await fsp.readdir(root, { withFileTypes: true }); } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  for (const entry of names) {
    if (!entry.isDirectory()) continue;
    if (!entry.name.startsWith('@')) { candidates.push(entry.name); continue; }
    for (const inner of await fsp.readdir(path.join(root, entry.name), { withFileTypes: true })) if (inner.isDirectory()) candidates.push(`${entry.name}/${inner.name}`);
  }
  const removed = candidates.filter(name => { const m = WIN_CPU_PACKAGE.exec(name); return m && m[1] !== arch; }).sort();
  for (const name of removed) await fsp.rm(path.join(root, ...name.split('/')), { recursive: true, force: true });
  return removed;
}

/** PE の Machine（.exe・.dll の頭）。PE でなければ null */
async function peMachine(file) {
  const handle = await fsp.open(file, 'r');
  try {
    const head = Buffer.alloc(4096);
    const { bytesRead } = await handle.read(head, 0, head.length, 0);
    if (bytesRead < 64 || head.readUInt16LE(0) !== 0x5a4d) return null;
    const at = head.readUInt32LE(0x3c);
    if (at + 6 > bytesRead || head.readUInt32LE(at) !== 0x4550) return null;
    return head.readUInt16LE(at + 4);
  } finally { await handle.close(); }
}

const PE_ARM64 = new Set([0xaa64, 0xa641]);   // ARM64・ARM64EC

/**
 * x64 の配布物に ARM64 の .exe・.dll が残っていれば止める。新しい 7-Zip はそれを ARM64 フィルターで固め、インストーラーの展開器（7-Zip 16 系の nsis7z）が
 * 読めずに黙って落とすので、manifest と合わず無停止の更新が使えなくなる（.node は拡張子で外れてフィルターが掛からず、落ちない）。
 * 外す仕組み（上の 2 つ）が拾わない新しい依存を、ビルドの時点で見つけるため。arm64 の配布物は自分の CPU のファイルなので見ない
 */
async function assertNoForeignArm64(appDir, arch) {
  if (arch !== 'x64') return;
  const found = [];
  const walk = async dir => {
    for (const entry of await fsp.readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile() && /\.(exe|dll)$/i.test(entry.name) && PE_ARM64.has(await peMachine(full))) found.push(path.relative(appDir, full).split(path.sep).join('/'));
    }
  };
  await walk(appDir);
  if (found.length) throw new Error(`the x64 package contains ARM64 executables that the NSIS installer silently drops (the zero-downtime update would not be usable): ${found.sort().join(', ')}. Remove them before the manifest (scripts/pack-runtime.cjs)`);
}

/** resources\runtime と resources\app\manifest.json を作る。context は electron-builder の afterPack の引数（appOutDir・arch・electronPlatformName） */
async function packRuntime(context, { config = JSON.parse(fs.readFileSync(CONFIG, 'utf8')), ...options } = {}) {
  if (context.electronPlatformName !== 'win32') return null;
  const arch = context.arch === 3 ? 'arm64' : 'x64';
  const entry = config.win32?.[arch];
  if (!entry) throw new Error(`scripts/node-runtime.json has no entry for win32 ${arch}`);
  const resources = path.join(context.appOutDir, 'resources');
  const appDir = path.join(resources, 'app');
  const runtimeDir = path.join(resources, 'runtime');
  const nodeExe = await ensureNodeExe(entry, { version: config.version, arch, ...options });
  await fsp.mkdir(runtimeDir, { recursive: true });
  await fsp.copyFile(nodeExe, path.join(runtimeDir, 'node.exe'));
  const runtime = { schema: RUNTIME_SCHEMA, node: { version: config.version, arch, file: 'node.exe', size: entry.size, sha256: entry.sha256 } };
  // agent-browser は pack-agent-browser.cjs が resources\agent-browser に置く。実行場所にもハードリンクで置くので、中身の SHA-256 を控える
  const agentBrowser = path.join(resources, 'agent-browser', 'agent-browser.exe');
  if (fs.existsSync(agentBrowser)) runtime.agentBrowser = { dir: 'agent-browser', file: 'agent-browser.exe', ...await hashFile(agentBrowser) };
  await fsp.writeFile(path.join(runtimeDir, 'runtime.json'), `${JSON.stringify(runtime, null, 2)}\n`);
  const appVersion = JSON.parse(await fsp.readFile(path.join(appDir, 'package.json'), 'utf8')).version;
  const pruned = await pruneOtherPrebuilds(appDir, arch);
  const prunedPackages = await pruneOtherCpuPackages(appDir, arch);
  if (prunedPackages.length) console.log(`  • pack-runtime: removed packages for other CPUs from the ${arch} package: ${prunedPackages.join(', ')}`);
  await assertNoForeignArm64(appDir, arch);
  const manifest = await buildManifest(appDir, { appVersion });
  await fsp.writeFile(path.join(appDir, MANIFEST_FILE), `${JSON.stringify(manifest, null, 2)}\n`);
  return { runtime, pruned, prunedPackages, manifest: { appVersion, buildHash: manifest.buildHash, files: Object.keys(manifest.files).length } };
}

module.exports = packRuntime;
module.exports.packRuntime = packRuntime;
module.exports.ensureNodeExe = ensureNodeExe;
module.exports.pruneOtherPrebuilds = pruneOtherPrebuilds;
module.exports.pruneOtherCpuPackages = pruneOtherCpuPackages;
module.exports.assertNoForeignArm64 = assertNoForeignArm64;
module.exports.hashFile = hashFile;
module.exports.RUNTIME_SCHEMA = RUNTIME_SCHEMA;
