// Windows の NSIS インストーラーが、内側の app-*.7z の全部をインストール時の展開器（nsis7z.dll）で出せることを確かめる。
// 7za（新しい 7-Zip）では読めるが nsis7z（7-Zip 19.00）では読めないフィルターのファイルは、インストール時にエラーなく欠ける。
// 使い方: node scripts/verify-nsis-extraction.mjs <インストーラーか dist-desktop> [--require-arch=x64,arm64]
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const MAX_OUTPUT = 64 * 1024;
const MAX_7Z_LISTING_OUTPUT = 16 * 1024 * 1024;

const normalize = name => name.split(path.sep).join('/');
const capOutput = (text, limit) => text.length > limit ? `${text.slice(0, limit)}\n… (output truncated)` : text;

function run(file, args, { cwd, env, maxOutput = MAX_OUTPUT } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { cwd, env: { ...process.env, ...env }, windowsHide: true });
    let stdout = '', stderr = '';
    child.stdout?.on('data', chunk => { stdout = capOutput(stdout + chunk, maxOutput); });
    child.stderr?.on('data', chunk => { stderr = capOutput(stderr + chunk, MAX_OUTPUT); });
    child.on('error', reject);
    child.on('close', code => {
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(`${path.basename(file)} exited with ${code}${stderr ? `: ${stderr.trim()}` : stdout ? `: ${stdout.trim()}` : ''}`));
    });
  });
}

/** 7z l -slt のファイル一覧（相対パス → 大きさ）。フォルダーとアーカイブ自身の情報は除く */
export function parse7zListSlt(text) {
  const entries = new Map();
  for (const block of text.split(/\r?\n\r?\n/)) {
    const name = /^Path = (.+)$/m.exec(block)?.[1];
    const sizeText = /^Size = (\d+)$/m.exec(block)?.[1];
    const attributes = /^Attributes = (.*)$/m.exec(block)?.[1] ?? '';
    if (!name || sizeText === undefined || attributes.includes('D')) continue;
    entries.set(name.replaceAll('\\', '/'), Number(sizeText));
  }
  return entries;
}

async function walkFiles(dir, base = dir) {
  const files = [];
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...await walkFiles(full, base));
    else if (entry.isFile()) files.push(full);
  }
  return files;
}

async function filesWithSizes(dir) {
  const entries = new Map();
  for (const file of await walkFiles(dir)) entries.set(normalize(path.relative(dir, file)), (await fs.stat(file)).size);
  return entries;
}

/** app-*.7z の一覧と、nsis7z.dll が出した木を突き合わせる。返り値は不足・大きさ違い・余分なファイル */
export async function compareExtractedFiles(expected, extractedDir) {
  const actual = await filesWithSizes(extractedDir);
  const missing = [], different = [], extra = [];
  for (const [name, size] of expected) {
    if (!actual.has(name)) missing.push(name);
    else if (actual.get(name) !== size) different.push({ name, expected: size, actual: actual.get(name) });
  }
  for (const name of actual.keys()) if (!expected.has(name)) extra.push(name);
  return { missing: missing.sort(), different: different.sort((a, b) => a.name.localeCompare(b.name)), extra: extra.sort() };
}

function compareFailure(archiveName, comparison) {
  const lines = [];
  if (comparison.missing.length) lines.push(`missing: ${comparison.missing.slice(0, 20).join(', ')}${comparison.missing.length > 20 ? ` (+${comparison.missing.length - 20} more)` : ''}`);
  if (comparison.different.length) lines.push(`different size: ${comparison.different.slice(0, 20).map(({ name, expected, actual }) => `${name} (${actual} != ${expected})`).join(', ')}${comparison.different.length > 20 ? ` (+${comparison.different.length - 20} more)` : ''}`);
  if (comparison.extra.length) lines.push(`extra: ${comparison.extra.slice(0, 20).join(', ')}${comparison.extra.length > 20 ? ` (+${comparison.extra.length - 20} more)` : ''}`);
  return lines.length ? `${archiveName}: the files extracted by nsis7z.dll do not match the archive — ${lines.join('; ')}` : null;
}

/** nsis7z.dll を、インストーラーと同じ呼び方（出力先を SetOutPath で選び CallInstDLL … Extract）で呼ぶ小さな NSIS 実行ファイルのソース */
export function extractorNsiSource() {
  return [
    'OutFile "extractor.exe"',
    'SilentInstall silent',
    'RequestExecutionLevel user',
    'Unicode true',
    '',
    'Section',
    '  SetOverwrite on',
    '  CreateDirectory "$EXEDIR\\extracted"',
    '  SetOutPath "$EXEDIR\\extracted"',
    '  Push "$EXEDIR\\app.7z"',
    '  CallInstDLL "$EXEDIR\\nsis7z.dll" Extract',
    'SectionEnd',
    '',
  ].join('\r\n');
}

async function firstExisting(candidates) {
  for (const file of candidates) {
    try { await fs.access(file); return file; } catch {}
  }
  return null;
}

async function resolve7za() {
  if (process.env.ELECTRON_BUILDER_7ZIP_PATH) return process.env.ELECTRON_BUILDER_7ZIP_PATH;
  const builderRequire = createRequire(require.resolve('app-builder-lib/package.json'));
  return builderRequire('./out/toolsets/7zip.js').getPath7za();
}

const WINDOWS_7Z_CANDIDATES = ['C:/Program Files/7-Zip/7z.exe', 'C:/Program Files (x86)/7-Zip/7z.exe'];

/** NSIS 形式を開くフル版の 7z.exe。7za.exe は 7z・zip などだけで NSIS を開けない */
export async function resolveInstaller7z({ env = process.env, candidates = WINDOWS_7Z_CANDIDATES } = {}) {
  if (env.PLEIAD_7Z_PATH) {
    if (await firstExisting([env.PLEIAD_7Z_PATH])) return env.PLEIAD_7Z_PATH;
    throw new Error(`PLEIAD_7Z_PATH does not exist: ${env.PLEIAD_7Z_PATH}`);
  }
  const found = await firstExisting(candidates);
  if (found) return found;
  throw new Error('7z.exe is required to read NSIS installers (7za.exe cannot read the NSIS format). Install 7-Zip or set PLEIAD_7Z_PATH.');
}

export async function resolveMakensis() {
  const dirs = [];
  if (process.env.ELECTRON_BUILDER_NSIS_DIR) dirs.push(process.env.ELECTRON_BUILDER_NSIS_DIR);
  try {
    const electronPackage = require.resolve('electron/package.json');
    const verified = path.join(path.dirname(electronPackage), 'verified-tools');
    for (const name of await fs.readdir(verified).catch(() => [])) if (/^nsis-/.test(name)) dirs.push(path.join(verified, name));
  } catch {}
  for (const dir of dirs) {
    const file = await firstExisting([path.join(dir, 'Bin', 'makensis.exe'), path.join(dir, 'makensis.exe')]);
    if (file) return { path: file, env: { NSISDIR: dir } };
  }
  const builderRequire = createRequire(require.resolve('app-builder-lib/package.json'));
  const found = await builderRequire('./out/toolsets/windows.js').getMakeNsisPath();
  if (!/makensis\.exe$/i.test(found.path)) throw new Error(`unsupported makensis launcher: ${found.path} (set ELECTRON_BUILDER_NSIS_DIR to an NSIS directory with Bin\\makensis.exe)`);
  return found;
}

function inferArch(file) {
  const match = /[-_](x64|arm64)\.exe$/i.exec(path.basename(file));
  return match?.[1]?.toLowerCase() ?? null;
}

async function installersOf(input) {
  const stat = await fs.stat(input).catch(() => null);
  if (stat?.isFile()) return [path.resolve(input)];
  if (!stat?.isDirectory()) throw new Error(`NSIS installer or directory not found: ${input}`);
  const installers = (await fs.readdir(input))
    .filter(name => /\.exe$/i.test(name) && !/uninstall/i.test(name))
    .sort()
    .map(name => path.join(input, name));
  if (!installers.length) throw new Error(`No NSIS installer (*.exe) in ${input}`);
  return installers;
}

/** app-*.7z 1 つを、インストーラーに入っていた nsis7z.dll で展開し、7z l -slt の一覧と突き合わせる */
export async function verifyArchiveWithNsis7z(archivePath, dllPath, { workDir, sevenZip, makensis, label = path.basename(archivePath) }) {
  await fs.mkdir(workDir, { recursive: true });
  const archive = path.join(workDir, 'app.7z');
  try { await fs.link(archivePath, archive); } catch { await fs.copyFile(archivePath, archive); }
  await fs.copyFile(dllPath, path.join(workDir, 'nsis7z.dll'));
  const listing = await run(sevenZip, ['l', '-slt', archive], { maxOutput: MAX_7Z_LISTING_OUTPUT });
  const expected = parse7zListSlt(listing.stdout);
  if (!expected.size) throw new Error(`${label}: 7z l -slt listed no files`);
  await fs.writeFile(path.join(workDir, 'extractor.nsi'), extractorNsiSource());
  await run(makensis.path, ['-V2', 'extractor.nsi'], { cwd: workDir, env: makensis.env });
  await run(path.join(workDir, 'extractor.exe'), [], { cwd: workDir });
  const comparison = await compareExtractedFiles(expected, path.join(workDir, 'extracted'));
  const failure = compareFailure(label, comparison);
  if (failure) throw new Error(failure);
  return { archive: path.basename(archivePath), files: expected.size, bytes: [...expected.values()].reduce((a, b) => a + b, 0) };
}

/** インストーラー 1 本を検査する。返り値は検査した内側の app-*.7z ごとの件数 */
export async function verifyInstaller(installer, { workRoot = os.tmpdir(), sevenZip, installer7z, makensis } = {}) {
  if (process.platform !== 'win32') throw new Error('verify-nsis-extraction must run on Windows (nsis7z.dll is an x86 Windows plugin)');
  sevenZip ??= await resolve7za();
  installer7z ??= await resolveInstaller7z();
  makensis ??= await resolveMakensis();
  const work = await fs.mkdtemp(path.join(workRoot, 'pleiad-nsis-verify-'));
  let keep = false;
  try {
    const unpackedInstaller = path.join(work, 'installer-files');
    await run(installer7z, ['x', installer, `-o${unpackedInstaller}`, '-y']);
    const files = await walkFiles(unpackedInstaller);
    const archives = files.filter(file => /^app-.*\.7z$/i.test(path.basename(file))).sort();
    const dll = files.find(file => path.basename(file).toLowerCase() === 'nsis7z.dll');
    if (!archives.length) throw new Error(`${path.basename(installer)}: no embedded app-*.7z was found`);
    if (!dll) throw new Error(`${path.basename(installer)}: embedded nsis7z.dll was not found`);
    const results = [];
    for (const embeddedArchive of archives) {
      const archiveName = path.basename(embeddedArchive);
      const dir = path.join(work, `case-${archiveName.replace(/[^a-z0-9_.-]/gi, '_')}`);
      results.push(await verifyArchiveWithNsis7z(embeddedArchive, dll, { workDir: dir, sevenZip, makensis, label: `${path.basename(installer)}: ${archiveName}` }));
    }
    return { installer, archives: results };
  } catch (error) {
    keep = true;
    error.message = `${error.message}\nNSIS extraction diagnostics retained in ${work}`;
    throw error;
  } finally {
    if (!keep) await fs.rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  }
}

/** ディレクトリのインストーラー（または 1 本のインストーラー）を検査する。requireArch: ['x64','arm64'] なら名前から両 CPU を要求する */
export async function verifyNsisExtraction(input = 'dist-desktop', { requireArch = [], ...options } = {}) {
  const installers = await installersOf(path.resolve(input));
  if (requireArch.length) {
    const present = new Set(installers.map(inferArch).filter(Boolean));
    const missing = requireArch.filter(arch => !present.has(arch));
    if (missing.length) throw new Error(`Missing Windows installer architecture${missing.length === 1 ? '' : 's'}: ${missing.join(', ')}`);
  }
  const results = [];
  for (const installer of installers) {
    const result = await verifyInstaller(installer, options);
    for (const item of result.archives) console.log(`${path.basename(installer)}: ${item.archive} extracts completely with its bundled nsis7z.dll (${item.files} files).`);
    results.push(result);
  }
  return results;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const requireArg = process.argv.slice(2).find(arg => arg.startsWith('--require-arch='));
  const positional = process.argv.slice(2).filter(arg => !arg.startsWith('--'));
  await verifyNsisExtraction(positional[0] ?? 'dist-desktop', { requireArch: requireArg ? requireArg.slice('--require-arch='.length).split(',').filter(Boolean) : [] });
}
