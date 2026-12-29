import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnChild, runSync } from './process.mjs';
import { systemTool } from './win-system.mjs';
import { parseCommand } from './command-line.mjs';
import { t } from './i18n.mjs';
import { AGENTS, agentOf } from './backends/agents.mjs';
import { dataDir } from './paths.cjs';
import { assertNotGuarded } from './test-guard.mjs';

/** id -> インストールの案内（エージェントの記述の cli.installUrl）。CLI を使わないもの（fake）は載らない */
export const INSTALL_URLS = Object.fromEntries(Object.entries(AGENTS).filter(([, a]) => a.cli?.installUrl).map(([id, a]) => [id, a.cli.installUrl]));

/** id -> 公式の 1 行の入れ方（エージェントの記述の cli.installCommand。関数ならサーバーの OS で決める）。確かめていないもの・その OS に無いものは載らない */
export function installCommandOf(id, platform = process.platform) {
  const c = AGENTS[id]?.cli?.installCommand;
  return (typeof c === 'function' ? c(platform) : c) || null;
}

/** 「見つかった中で一番新しい安定版」を選ぶエージェント（記述の cli.pickNewest）の記述を返す */
function pickAgentOf(id) {
  const agent = AGENTS[id];
  return agent?.cli?.pickNewest ? { id, agent } : null;
}
const VERSION_TIMEOUT_MS = 5_000;
const VERSION_OUTPUT_CHARS = 4_000;
const CACHE_VERSION = 1;
const CACHE_ENTRIES_MAX = 100;
const STORE_REGISTRY_PARENT = 'HKCU\\Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\AppModel\\Repository\\Packages';
const STORE_SCAN_MS = 60_000;
const STORE_QUERY_TIMEOUT_MS = 1_000;
const STORE_OUTPUT_CHARS = 256_000;
const storeScan = { at: 0, roots: [] };
const cliCacheFiles = new Map();
const cliPrefsCache = new Map();
const cliSelectionLogs = new Map();
const cliUnreadable = new Map();
// 版を読めなかった（timeout・起動の失敗）候補は、この間は読み直さない。同期で待つので、読めないまま毎ターンの前に 5 秒止まらないように
const PROBE_RETRY_MS = 300_000;
const cliProbeBackoff = new Map();

const pathKeyOf = (env) => Object.keys(env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH';
const pathDelimiter = (platform) => (platform === 'win32' ? ';' : ':');
const normalizePath = (file, platform) => {
  const normalized = path.resolve(file);
  return platform === 'win32' ? normalized.toLowerCase() : normalized;
};
const homeOf = (env, platform) => (platform === 'win32' ? env.USERPROFILE || env.HOME : env.HOME || env.USERPROFILE) || os.homedir();
const realPath = (file) => {
  try { return (fs.realpathSync.native ?? fs.realpathSync)(file); } catch { return file; }
};

function standardExecutableDirs(env, home) {
  const dirs = [path.join(home, '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin'];
  if (env.APPDATA) dirs.push(path.join(env.APPDATA, 'npm'));
  return dirs;
}

export function findExecutable(command, env = process.env, platform = process.platform) {
  const dirs = standardExecutableDirs(env, homeOf(env, platform));
  // エージェントの独自の置き場（エージェントの記述の cli.searchDirs。agy の `%LOCALAPPDATA%\agy\bin` など）。
  // **PATH だけを見ていると見つからない**: 起動済みの Pleiad は PATH の変更を拾えないので、入れた直後に「再確認」を押しても
  // 未インストールのままになる。置き場を直接見て、再起動を要らなくする
  for (const a of Object.values(AGENTS)) dirs.push(...(a.cli?.searchDirs?.(env) ?? []));
  const roots = /[\\/]/.test(command) ? [''] : [...String(env[pathKeyOf(env)] || '').split(pathDelimiter(platform)).filter(Boolean), ...dirs];
  const exts = platform === 'win32' ? ['', '.exe', '.cmd', '.bat'] : [''];
  for (const root of roots) for (const ext of exts) {
    const candidate = root ? path.join(root, command + ext) : command + ext;
    if (platform === 'win32' && !/\.(exe|cmd|bat|com)$/i.test(candidate)) continue;
    try {
      if (!fs.statSync(candidate).isFile()) continue;
      fs.accessSync(candidate, platform === 'win32' ? fs.constants.F_OK : fs.constants.X_OK);
      return path.resolve(candidate);
    } catch {}
  }
  return null;
}

function executableFile(file, platform) {
  try {
    if (!fs.statSync(file).isFile()) return null;
    fs.accessSync(file, platform === 'win32' ? fs.constants.F_OK : fs.constants.X_OK);
    return path.resolve(file);
  } catch { return null; }
}

function executableFilesIn(dir, command, platform) {
  const exts = platform === 'win32' ? ['.exe', '.cmd', '.bat'] : [''];
  const out = [];
  for (const ext of exts) {
    const file = executableFile(path.join(dir, command + ext), platform);
    if (file) out.push(file);
  }
  return out;
}

function executableFilesOnPath(command, env, platform) {
  const out = [];
  for (const dir of String(env[pathKeyOf(env)] || '').split(pathDelimiter(platform)).filter(Boolean)) out.push(...executableFilesIn(dir, command, platform));
  return out;
}

function npmrcPrefixes({ env, home, readFile = fs.readFileSync }) {
  const file = env.npm_config_userconfig || env.NPM_CONFIG_USERCONFIG || path.join(home, '.npmrc');
  let text;
  try { text = String(readFile(file, 'utf8')); } catch { return []; }
  const prefixes = [];
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*prefix\s*=\s*(.+?)\s*$/.exec(line);
    if (!match || match[1].startsWith('#')) continue;
    prefixes.push(match[1].replace(/^['"]|['"]$/g, ''));
  }
  return prefixes;
}

function npmGlobalBinDirs({ env, platform, home }) {
  const dirs = [];
  if (platform === 'win32') {
    if (env.APPDATA) dirs.push(path.join(env.APPDATA, 'npm'));
    for (const key of ['ProgramFiles', 'ProgramW6432']) if (env[key]) dirs.push(path.join(env[key], 'nodejs'));
  } else {
    dirs.push('/usr/local/bin', '/opt/homebrew/bin');
  }
  for (const npm of executableFilesOnPath('npm', env, platform)) dirs.push(path.dirname(npm));
  for (const prefix of npmrcPrefixes({ env, home })) dirs.push(platform === 'win32' ? prefix : path.join(prefix, 'bin'));
  const seen = new Set();
  return dirs.filter((dir) => {
    const key = normalizePath(dir, platform);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function dedupeExecutables(rows, platform) {
  const seen = new Map();
  const out = [];
  for (const row of rows) {
    const key = normalizePath(realPath(row.path), platform);
    if (seen.has(key)) { keepAppSource(out, seen.get(key), row); continue; }
    seen.set(key, out.length);
    out.push(row);
  }
  return out;
}

/** 同じ実体が別の source でも見つかったとき、残す行がアプリ同梱の印（codex-app）を落とさないようにする（安定版の側で比べる印のため） */
function keepAppSource(out, index, dropped) {
  if (dropped.source === 'codex-app' && out[index].source !== 'codex-app') out[index] = { ...out[index], source: 'codex-app' };
}

function parseCodexStoreRoot(output) {
  const match = /^\s*PackageRootFolder\s+REG_SZ\s+(.+?)\s*$/im.exec(String(output ?? ''));
  return match ? match[1].trim() : null;
}

function queryCodexStorePackageRoots() {
  const reg = systemTool('reg');
  const parent = runSync(reg, ['query', STORE_REGISTRY_PARENT], { timeoutMs: STORE_QUERY_TIMEOUT_MS, maxOutputChars: STORE_OUTPUT_CHARS });
  if (parent.exitCode !== 0) return [];
  const keys = [...new Set(String(parent.stdout ?? '').split(/\r?\n/)
    .map((line) => /^HKEY_CURRENT_USER\\.+\\Packages\\OpenAI\.Codex_[^\r\n]+$/i.exec(line)?.[0] ?? null)
    .filter(Boolean))];
  const roots = [];
  for (const key of keys) {
    const row = runSync(reg, ['query', key, '/v', 'PackageRootFolder'], { timeoutMs: STORE_QUERY_TIMEOUT_MS, maxOutputChars: STORE_OUTPUT_CHARS });
    const root = row.exitCode === 0 ? parseCodexStoreRoot(row.stdout) : null;
    if (root) roots.push(root);
  }
  return roots;
}

function codexStorePackageRoots({ env, platform, query = queryCodexStorePackageRoots, now = Date.now }) {
  if (platform !== 'win32' || !env.LOCALAPPDATA) return [];
  if (query === queryCodexStorePackageRoots && now() - storeScan.at < STORE_SCAN_MS) return storeScan.roots;
  let roots = [];
  try { roots = query(); } catch { roots = []; }
  roots = [...new Set(roots.filter((root) => typeof root === 'string' && root.trim()).map((root) => root.trim()))];
  if (query === queryCodexStorePackageRoots) { storeScan.at = now(); storeScan.roots = roots; }
  return roots;
}

function codexAppBinDirs({ env, platform, home, storeQuery = undefined }) {
  const base = platform === 'win32' ? (env.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, 'OpenAI', 'Codex', 'bin') : null)
    : platform === 'darwin' ? path.join(home, 'Library', 'Application Support', 'OpenAI', 'Codex', 'bin')
    : path.join(env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'OpenAI', 'Codex', 'bin');
  const dirs = [];
  if (base) {
    let entries = [];
    try { entries = fs.readdirSync(base, { withFileTypes: true }); } catch { entries = []; }
    dirs.push(...entries.filter((entry) => entry.isDirectory()).map((entry) => path.join(base, entry.name)));
  }
  for (const root of codexStorePackageRoots({ env, platform, query: storeQuery })) dirs.push(path.join(root, 'app', 'resources'));
  return dirs;
}

function candidateRowsFor(id, { env, platform, home, storeQuery = undefined }) {
  const cli = AGENTS[id]?.cli;
  if (!cli) return [];
  const rows = executableFilesOnPath(cli.exe, env, platform).map((file) => ({ path: file, source: 'path' }));
  // PATH のあとは、エージェントの記述の置き場と、インストーラが使う定番の置き場を見る。
  // fallback: 'first-candidate'（Claude）は記述の候補を先に、'find-executable'（Codex）と版を選ばないエージェントは findExecutable と同じ順を先に並べる
  const declared = cli.candidateDirs?.({ env, platform, home, storeQuery, npmGlobalBinDirs, codexAppBinDirs }) ?? [];
  const fallbackDirs = [...standardExecutableDirs(env, home), ...(cli.searchDirs?.(env) ?? [])]
    .map((dir) => ({ source: 'install-dir', dir }));
  const dirs = cli.fallback === 'first-candidate' ? [...declared, ...fallbackDirs] : [...fallbackDirs, ...declared];
  const seenDirs = new Set();
  for (const { source, dir } of dirs) {
    if (!dir) continue;
    const key = normalizePath(dir, platform);
    if (seenDirs.has(key)) continue;
    seenDirs.add(key);
    for (const file of executableFilesIn(dir, cli.exe, platform)) rows.push({ path: file, source });
  }
  return dedupeExecutables(cli.excludeCandidate ? rows.filter((row) => !cli.excludeCandidate(row.path)) : rows, platform);
}

export function cliCandidatePaths(id, { env = process.env, platform = process.platform, home = homeOf(env, platform), storeQuery = undefined } = {}) {
  return candidateRowsFor(id, { env, platform, home, storeQuery });
}

/**
 * npm の .cmd/.bat の包み（"%_prog%" "%dp0%\node_modules\…\bin\x.js" %*）を、中のスクリプトに解く。
 * 戻り値は { kind: 'node', script } か { kind: 'exe', script }、解けなければ null。
 * 包みは cmd.exe 経由でしか起こせず、保持役（shell: false）では起こせない
 */
export function unwrapCommandShim(file, { readFile = fs.readFileSync, platform = process.platform } = {}) {
  if (platform !== 'win32' || !/\.(cmd|bat)$/i.test(String(file))) return null;
  let text;
  try { text = String(readFile(file, 'utf8')); } catch { return null; }
  const dir = path.dirname(file);
  // %dp0% は包みのフォルダー（末尾に \）。JS のスクリプトを先に、無ければ node.exe 以外の実行ファイルを取る
  const candidates = [...text.matchAll(/%dp0%[\\/]+([^"\r\n]+?\.(?:js|mjs|cjs|exe))(?=["\s])/gi)]
    .map(m => path.resolve(dir, m[1].replace(/[\\/]+/g, path.sep)));
  let target = candidates.find(p => /\.[cm]?js$/i.test(p))
    ?? candidates.find(p => /\.exe$/i.test(p) && !/^node\.exe$/i.test(path.basename(p)));
  if (!target) {
    const simple = /(?:^|[\r\n])\s*node(?:\.exe)?\s+(?:"([^"\r\n]+\.[cm]?js)"|([^\s]+\.[cm]?js))(?:\s|$)/im.exec(text);
    const raw = simple?.[1] ?? simple?.[2] ?? null;
    if (raw) {
      const expanded = /^%dp0%/i.test(raw) ? path.join(dir, raw.slice(5).replace(/^[\\/]+/, '')) : raw;
      target = path.isAbsolute(expanded) ? expanded : path.resolve(dir, expanded);
    }
  }
  if (!target) return null;
  try { if (!fs.statSync(target).isFile()) return null; } catch { return null; }
  return { kind: /\.exe$/i.test(target) ? 'exe' : 'node', script: target };
}

/**
 * 保持役が shell 無しで起こせる形に直す。.cmd/.bat は包みの中身（node のスクリプト・実行ファイル）に解く。
 * 解けなければ null（その子は保持役に載せない）
 */
export function directCommand(argv, { platform = process.platform, node = process.execPath } = {}) {
  const [command, ...args] = Array.isArray(argv) ? argv : [];
  if (!command) return null;
  if (platform !== 'win32' || !/\.(cmd|bat)$/i.test(String(command))) return { command, args };
  const inner = unwrapCommandShim(command, { platform });
  if (!inner) return null;
  return inner.kind === 'node' ? { command: node, args: [inner.script, ...args] } : { command: inner.script, args };
}

function resolveCliArgv(exe, args, { id, packageName, platform = process.platform, node = process.execPath, fallback = true } = {}) {
  if (exe && packageName && /\.(cmd|bat)$/i.test(exe)) {
    try {
      const packageDir = path.join(path.dirname(exe), 'node_modules', packageName);
      const metadata = JSON.parse(fs.readFileSync(path.join(packageDir, 'package.json'), 'utf8'));
      const bin = typeof metadata.bin === 'string' ? metadata.bin : metadata.bin?.[id];
      const script = bin && path.resolve(packageDir, bin);
      if (script && /\.[cm]?js$/i.test(script) && fs.statSync(script).isFile()) return [node, script, ...args];
      // 包みの中身がネイティブの実行ファイル（@opencode/cli の bin/opencode.exe）なら、cmd を挟まずに直に起こす
      if (script && platform === 'win32' && /\.exe$/i.test(script) && fs.statSync(script).isFile()) return [script, ...args];
    } catch {}
  }
  // 包みの中身の場所が分からない（npmPackage の書かれていない CLI・別の置き方の包み）ときは、包みの本文から解く
  if (exe && /\.(cmd|bat)$/i.test(exe)) {
    const direct = directCommand([exe, ...args], { platform, node });
    if (direct) return [direct.command, ...direct.args];
    if (!fallback) return null;
  }
  // 解けなかった包み（.cmd/.bat）は、fallback が無ければ null（版の確かめでは cmd を挟んで起こさない）。ふつうの実行ファイルはそのまま
  const isShim = exe && /\.(cmd|bat)$/i.test(exe);
  return exe && (fallback || !isShim) ? [exe, ...args] : null;
}

export function parseCliVersion(text) {
  const match = /(?:^|\s)v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?)(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?=\s|$|[,;:!?)\]]|\.(?:\s|$))/.exec(String(text ?? ''));
  if (!match) return null;
  return { version: match[1], prerelease: match[1].includes('-') };
}

function comparePrerelease(a, b) {
  const aa = a.split('.'), bb = b.split('.');
  for (let i = 0; i < Math.max(aa.length, bb.length); i++) {
    if (aa[i] === undefined) return -1;
    if (bb[i] === undefined) return 1;
    const an = /^\d+$/.test(aa[i]), bn = /^\d+$/.test(bb[i]);
    if (an && bn) {
      const diff = Number(aa[i]) - Number(bb[i]);
      if (diff) return diff;
    } else if (an !== bn) return an ? -1 : 1;
    else if (aa[i] !== bb[i]) return aa[i] < bb[i] ? -1 : 1;
  }
  return 0;
}

export function compareCliVersions(a, b) {
  const [abase, apre = null] = String(a).split('-', 2);
  const [bbase, bpre = null] = String(b).split('-', 2);
  const an = abase.split('.').map(Number), bn = bbase.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const diff = (an[i] || 0) - (bn[i] || 0);
    if (diff) return diff;
  }
  if (apre === bpre) return 0;
  if (apre === null) return 1;
  if (bpre === null) return -1;
  return comparePrerelease(apre, bpre);
}

function fileStamp(file, platform) {
  const stat = fs.statSync(file);
  return {
    path: normalizePath(file, platform),
    realPath: normalizePath(realPath(file), platform),
    mtimeMs: stat.mtimeMs,
    size: stat.size,
  };
}

function probeIdentity(candidate, argv, platform, node) {
  const files = [candidate];
  const target = argv?.[0] === node ? argv[1] : argv?.[0];
  if (target && normalizePath(target, platform) !== normalizePath(candidate, platform)) files.push(target);
  const stamps = [];
  for (const file of files) {
    try { stamps.push(fileStamp(file, platform)); } catch { return null; }
  }
  return JSON.stringify({ candidate: normalizePath(candidate, platform), stamps });
}

function cacheStamp(file) {
  try {
    const stat = fs.statSync(file);
    return `${stat.mtimeMs}:${stat.size}`;
  } catch { return 'missing'; }
}

function readCliCache(file) {
  const stamp = cacheStamp(file);
  const held = cliCacheFiles.get(file);
  if (held?.stamp === stamp) return held.entries;
  let entries = [];
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    // 版を読めたものだけを覚える（失敗の行は読まない。一時的な失敗が残らないように）
    if (parsed?.version === CACHE_VERSION && Array.isArray(parsed.entries)) entries = parsed.entries.filter((row) => row && typeof row.key === 'string' && typeof row.version === 'string' && row.version);
  } catch {}
  cliCacheFiles.set(file, { stamp, entries });
  return entries;
}

function writeCliCache(file, entries, env) {
  const kept = entries.slice(-CACHE_ENTRIES_MAX);
  try {
    assertNotGuarded(file, 'write the CLI version cache in', env);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ version: CACHE_VERSION, entries: kept }, null, 2), 'utf8');
    fs.renameSync(tmp, file);
  } catch {}
  // 書けなかったとき（試験の守り・読み取り専用）も、このプロセスの間は覚えておく（毎回 --version を走らせない）
  cliCacheFiles.set(file, { stamp: cacheStamp(file), entries: kept });
}

function defaultVersionProbe(command, args) {
  const result = runSync(command, args, { timeoutMs: VERSION_TIMEOUT_MS, maxOutputChars: VERSION_OUTPUT_CHARS });
  return {
    ok: result.exitCode === 0,
    output: `${result.stdout}\n${result.stderr}`,
    error: result.startError ?? (result.timedOut ? 'timeout' : (result.exitCode === 0 ? null : `exit ${result.exitCode ?? 'unknown'}`)),
    exitCode: result.exitCode,
  };
}

export function cliPrefKeyOf(id) {
  return pickAgentOf(id)?.agent.cli.prefKey ?? null;
}

function readPrefsCliPath(env, prefKey) {
  const file = path.join(dataDir({ env }), 'prefs.json');
  try { assertNotGuarded(file, 'read settings in', env); } catch { return null; }
  const key = `${file}\n${prefKey}`;
  const stamp = cacheStamp(file);
  const held = cliPrefsCache.get(key);
  if (held?.stamp === stamp) return held.value;
  let value = null;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (typeof parsed?.[prefKey] === 'string' && parsed[prefKey].trim()) value = parsed[prefKey].trim();
  } catch {}
  cliPrefsCache.set(key, { stamp, value });
  return value;
}

export function configuredCliPath(id, { env = process.env } = {}) {
  const prefKey = cliPrefKeyOf(id);
  return prefKey ? readPrefsCliPath(env, prefKey) : null;
}

function expandHome(file, home) {
  if (file === '~') return home;
  if (file.startsWith('~/') || file.startsWith('~\\')) return path.join(home, file.slice(2));
  return file;
}

function logCliOnce(id, kind, line, log) {
  const key = `${id}\n${kind}`;
  if (cliSelectionLogs.get(key) === line) return;
  cliSelectionLogs.set(key, line);
  log(line);
}

function describeProbe(row) {
  if (row.version) return `${row.path}=${row.version}${row.prerelease ? ' (pre-release)' : ''}`;
  return `${row.path}=unreadable${row.error ? ` (${row.error})` : ''}`;
}

function probeStamp(file) {
  try {
    const stat = fs.statSync(file);
    return { size: stat.size, mtimeMs: stat.mtimeMs };
  } catch { return { size: 0, mtimeMs: 0 }; }
}

/** 版とサイズが同じ実行ファイルは同じ中身の写しとみなし、一覧では先に見つかった 1 行にまとめる */
function dedupeProbed(rows, platform) {
  const seen = new Map();
  const out = [];
  for (const row of rows) {
    if (!row.version) { out.push(row); continue; }
    const key = `${row.version}:${row.size ?? 0}`;
    if (seen.has(key)) { keepAppSource(out, seen.get(key), row); continue; }
    seen.set(key, out.length);
    out.push(row);
  }
  return out;
}

function compareCandidateRows(a, b) {
  const rank = (row) => (row.version ? (row.prerelease ? 2 : 1) : 3);
  const diff = rank(a) - rank(b);
  if (diff) return diff;
  if (a.version && b.version) return compareCliVersions(b.version, a.version);
  return String(a.path).localeCompare(String(b.path));
}

/** Codex のデスクトップアプリに同梱の実行ファイルは、アプリが製品として使っている版なので、前リリースの印が付いていても安定版の側で比べる */
function countsAsStable(row) {
  return !row.prerelease || row.source === 'codex-app';
}

export function stableCliVersion(value) {
  if (typeof value !== 'string') return null;
  const parsed = parseCliVersion(value);
  return parsed?.version === value && !parsed.prerelease ? value : null;
}

function probeFailureState(raw, ok, output, error) {
  if (ok) return 'invalid';
  const object = typeof raw === 'object' && raw ? raw : {};
  const exitCode = Number.isInteger(object.exitCode) ? object.exitCode : null;
  const errorText = String(error ?? '');
  const missingExit = exitCode === 127 || exitCode === 9009 || /^exit\s+(127|9009)\b/i.test(errorText);
  const missingText = /command not found|was not found|not installed|could not find|cannot find|no such file or directory/i.test(String(output ?? ''));
  return missingExit || missingText ? 'invalid' : 'unverified';
}

function probeCliCandidates(id, agent, candidates, { env, platform, cacheDir, probeVersion, node, now, forceProbe = false, stopAfterReadable = false }) {
  const cacheFile = path.join(cacheDir, `${id}-cli-versions.json`);
  const entries = [...readCliCache(cacheFile)];
  let cacheChanged = false;
  const probed = [];
  for (const candidate of candidates) {
    const argv = resolveCliArgv(candidate.path, ['--version'], { id, packageName: agent.cli.npmPackage, platform, node, fallback: false });
    const key = argv ? probeIdentity(candidate.path, argv, platform, node) : null;
    const cached = key ? entries.find((row) => row.key === key) : null;
    if (cached) {
      probed.push({ ...candidate, version: cached.version, prerelease: cached.version.includes('-'), error: null, cached: true, probeState: 'readable' });
      if (stopAfterReadable) break;
      continue;
    }
    // 何度やっても変わらない失敗（版の字が無い・本体が無いことを告げる）は、このプロセスの間だけ覚える
    const stuckKey = key ? `${cacheFile}\n${key}` : null;
    const stuck = !forceProbe && stuckKey ? cliUnreadable.get(stuckKey) : null;
    if (stuck) {
      probed.push({ ...candidate, version: null, prerelease: false, error: stuck.error ?? stuck, cached: true, probeState: 'invalid' });
      continue;
    }
    const backedOff = !forceProbe && stuckKey ? cliProbeBackoff.get(stuckKey) : null;
    if (backedOff && now() - backedOff.at < PROBE_RETRY_MS) {
      probed.push({ ...candidate, version: null, prerelease: false, error: backedOff.error, cached: true, probeState: 'unverified' });
      continue;
    }
    let row;
    if (!argv || !key) row = { ...candidate, version: null, prerelease: false, error: 'shim could not be resolved', probeState: 'unverified' };
    else {
      const raw = probeVersion(argv[0], argv.slice(1));
      const output = typeof raw === 'string' ? raw : raw?.output;
      const ok = typeof raw === 'string' ? true : raw?.ok !== false;
      const parsed = ok ? parseCliVersion(output) : null;
      if (parsed) {
        row = { ...candidate, version: parsed.version, prerelease: parsed.prerelease, error: null, probeState: 'readable' };
        // 版を読めたものだけを、ファイルにもメモリにも覚える
        entries.push({ key, path: candidate.path, version: parsed.version, checkedAt: new Date().toISOString() });
        cacheChanged = true;
      } else {
        const error = (typeof raw === 'object' && raw?.error) || 'version unreadable';
        const probeState = probeFailureState(raw, ok, output, error);
        row = { ...candidate, version: null, prerelease: false, error, probeState };
        // 起動できて exit 0 なのに版の字が無い・本体が無いことを告げる、は変わらない失敗。timeout・起動の失敗・その他の exit は一時的かもしれないので、
        // 版もファイルも覚えず、一定の間（PROBE_RETRY_MS）だけ読み直さない
        if (probeState === 'invalid' && stuckKey) cliUnreadable.set(stuckKey, { error });
        else if (stuckKey) cliProbeBackoff.set(stuckKey, { at: now(), error });
      }
    }
    probed.push(row);
    if (stopAfterReadable && row.version) break;
  }
  if (cacheChanged) writeCliCache(cacheFile, entries, env);
  return probed;
}

function logAutomaticCliSelection(id, result, candidates, log) {
  const line = `  ${id} CLI: selected ${result.path ?? 'none'}${result.version ? ` (${result.version})` : ''}; reason: ${result.reason}; candidates: ${candidates.map(describeProbe).join(', ') || 'none'}`;
  logCliOnce(id, 'auto', line, log);
}

export function selectCliExecutable(id, { env = process.env, platform = process.platform, home = homeOf(env, platform), cacheDir = dataDir({ env }), probeVersion = defaultVersionProbe, node = process.execPath, log = console.error, storeQuery = undefined, now = Date.now, forceProbe = false } = {}) {
  const pick = pickAgentOf(id);
  if (!pick) return { path: null, version: null, reason: 'not-selecting', candidates: [] };
  const { agent } = pick;
  const candidates = candidateRowsFor(id, { env, platform, home, storeQuery });
  const probed = probeCliCandidates(id, agent, candidates, { env, platform, cacheDir, probeVersion, node, now, forceProbe });
  const stamped = dedupeProbed(probed.map((row) => ({ ...row, ...probeStamp(row.path) })), platform);
  const usable = stamped.filter((row) => row.version);
  const stable = usable.filter(countsAsStable);
  const pool = stable.length ? stable : usable;
  const selected = pool.reduce((best, row) => (!best || compareCliVersions(row.version, best.version) > 0 ? row : best), null);
  const result = {
    path: selected?.path ?? null,
    version: selected?.version ?? null,
    reason: selected ? (stable.length ? 'latest-stable' : 'latest-prerelease') : 'no-readable-candidate',
    candidates: stamped,
  };
  if (!selected) {
    // 本体が無いことを告げた候補には戻らない。読めなかっただけの候補（timeout など）が残るときだけ、前の見つけ方に戻す
    const fallback = stamped.find((row) => row.probeState !== 'invalid')?.path ?? null;
    if (fallback) { result.path = fallback; result.reason = 'fallback-first-found'; }
  }
  logAutomaticCliSelection(id, result, stamped, log);
  return result;
}

function selectFirstCliExecutable(id, { env = process.env, platform = process.platform, home = homeOf(env, platform), cacheDir = dataDir({ env }), probeVersion = defaultVersionProbe, node = process.execPath, log = console.error, storeQuery = undefined, now = Date.now, forceProbe = false } = {}) {
  const agent = agentOf(id);
  if (!agent?.cli) return { path: null, version: null, reason: 'not-selecting', candidates: [] };
  const candidates = candidateRowsFor(id, { env, platform, home, storeQuery });
  const probed = probeCliCandidates(id, agent, candidates, { env, platform, cacheDir, probeVersion, node, now, forceProbe, stopAfterReadable: true });
  const stamped = dedupeProbed(probed.map((row) => ({ ...row, ...probeStamp(row.path) })), platform);
  const readable = stamped.find((row) => row.version) ?? null;
  const fallback = readable ? null : stamped.find((row) => row.probeState !== 'invalid') ?? null;
  const selected = readable ?? fallback;
  const result = {
    path: selected?.path ?? null,
    version: selected?.version ?? null,
    reason: readable ? 'first-readable' : fallback ? 'fallback-first-found' : 'no-readable-candidate',
    candidates: stamped,
  };
  logAutomaticCliSelection(id, result, stamped, log);
  return result;
}

function logCliOverride(id, source, exe, argv, log) {
  const line = `  ${id} CLI: selected ${exe ?? 'none'}; reason: ${source}; command: ${argv.join(' ')}`;
  logCliOnce(id, source, line, log);
}

export function sameExecutablePath(a, b, platform = process.platform) {
  if (!a || !b) return false;
  const aa = normalizePath(realPath(a), platform), bb = normalizePath(realPath(b), platform);
  return aa === bb || normalizePath(a, platform) === normalizePath(b, platform);
}

/** 1 つの実行ファイルに引数を付けて、シェルを挟まずに起こす形。包みを解けなければ null */
export function executableCommand(id, file, args, { platform = process.platform, node = process.execPath } = {}) {
  return resolveCliArgv(file, args, { id, packageName: AGENTS[id]?.cli?.npmPackage, platform, node, fallback: false });
}

/** 1 つの実行ファイルの版だけを読む（手で入れたパスの確かめ。キャッシュには乗せない） */
export function probeCliExecutable(id, file, { env = process.env, platform = process.platform, node = process.execPath, probeVersion = defaultVersionProbe } = {}) {
  const pick = pickAgentOf(id);
  if (!pick) return { path: file, exists: false, version: null, prerelease: false, unreadable: false };
  const resolved = executableFile(expandHome(file, homeOf(env, platform)), platform);
  if (!resolved) return { path: file, exists: false, version: null, prerelease: false, unreadable: false };
  const argv = executableCommand(id, resolved, ['--version'], { platform, node });
  if (!argv) return { path: resolved, exists: true, version: null, prerelease: false, unreadable: true, error: 'shim could not be resolved' };
  const raw = probeVersion(argv[0], argv.slice(1));
  const output = typeof raw === 'string' ? raw : raw?.output;
  const ok = typeof raw === 'string' ? true : raw?.ok !== false;
  const parsed = ok ? parseCliVersion(output) : null;
  return { path: resolved, exists: true, version: parsed?.version ?? null, prerelease: parsed?.prerelease === true, unreadable: !parsed, ...(parsed ? {} : { error: (typeof raw === 'object' && raw?.error) || 'version unreadable' }) };
}

/**
 * 設定画面が出す実行ファイルの状態。自動の選び方（selectCliExecutable）に、
 * 設定で選んだパス・環境変数・手で選んだパスが無いときの自動への退避を重ねる
 */
export function inspectCliSelection(id, { env = process.env, platform = process.platform, home = homeOf(env, platform), cacheDir = dataDir({ env }), probeVersion = defaultVersionProbe, node = process.execPath, log = console.error, storeQuery = undefined, publishedVersion = null, forceProbe = false } = {}) {
  const pick = pickAgentOf(id);
  if (!pick) return { mode: 'auto', selected: null, envCommand: null, missingSelected: false, unreadableSelected: false, automatic: null, effective: null, candidates: [], newerVersion: null, autoReason: 'not-selecting' };
  const selection = selectCliExecutable(id, { env, platform, home, cacheDir, probeVersion, node, log, storeQuery, forceProbe });
  const candidates = [...selection.candidates].sort(compareCandidateRows);
  const automatic = selection.path
    ? candidates.find((row) => sameExecutablePath(row.path, selection.path, platform)) ?? { path: selection.path, version: selection.version, prerelease: Boolean(selection.version?.includes('-')) }
    : null;
  const envCommand = env[pick.agent.cli.binEnv] || null;
  const configured = configuredCliPath(id, { env });
  let selected = null;
  let effective = automatic;
  let mode = 'auto';
  let missingSelected = false;
  let unreadableSelected = false;
  if (envCommand) {
    const argv = parseCommand(envCommand);
    const exe = argv[0] ? findExecutable(argv[0], env, platform) : null;
    mode = 'env';
    effective = exe ? { path: exe, version: null, prerelease: false } : { path: argv[0] ?? envCommand, version: null, prerelease: false, missing: true };
  } else if (configured) {
    const chosen = expandHome(configured, home);
    const file = executableFile(chosen, platform);
    selected = chosen;
    if (file) {
      mode = 'custom';
      const hit = candidates.find((row) => sameExecutablePath(row.path, file, platform));
      effective = hit ? { ...hit } : probeCliExecutable(id, file, { env, platform, node, probeVersion });
      unreadableSelected = effective.unreadable === true;
    } else {
      missingSelected = true;
      effective = automatic;
    }
  }
  const stableNewest = candidates.filter((row) => row.version && countsAsStable(row))
    .reduce((best, row) => (!best || compareCliVersions(row.version, best) > 0 ? row.version : best), null);
  const publishedStable = stableCliVersion(publishedVersion);
  const knownNewest = [stableNewest, publishedStable].reduce((best, version) => (version && (!best || compareCliVersions(version, best) > 0) ? version : best), null);
  const newerVersion = effective?.version && countsAsStable(effective) && knownNewest && compareCliVersions(knownNewest, effective.version) > 0 ? knownNewest : null;
  return { mode, selected, envCommand, envName: pick.agent.cli.binEnv ?? null, missingSelected, unreadableSelected, automatic, effective, candidates, newerVersion, autoReason: selection.reason };
}

// 更新中の一時的な欠落を、別の版に切り替える理由にしない。更新処理自身の inspect は実物を見る。
const updatingFiles = new Map();

// npm は .cmd を残して先に本体を外すことも、仮の本体を置くこともある。
// 版のキャッシュと同じく、入口と起動先（Node 自体を除く）の両方を比べる。
function updateIdentity(id, file) {
  const argv = executableCommand(id, file, []);
  return argv && probeIdentity(file, argv, process.platform, process.execPath);
}

export function trackCliUpdate(id, file, job) {
  updatingFiles.set(id, { file, job, identity: updateIdentity(id, file) });
  const clear = () => updatingFiles.delete(id);
  job.then(clear, clear);
}

export function cliReplacement(id) {
  const update = updatingFiles.get(id);
  if (!update) return null;
  return !update.identity || updateIdentity(id, update.file) !== update.identity ? update : null;
}

export function cliCommand(id, { env = process.env, platform = process.platform, home = homeOf(env, platform), cacheDir = dataDir({ env }), probeVersion = defaultVersionProbe, node = process.execPath, log = console.error, storeQuery = undefined, forceProbe = false } = {}) {
  if (cliReplacement(id)) return null;
  // **id は必ずバックエンド id で引く**（installation() は backend.id で引かれる。実行ファイル名は記述の cli.exe）
  const cli = agentOf(id)?.cli ?? null;
  const pick = pickAgentOf(id);
  const configured = cli?.binEnv ? env[cli.binEnv] : null;
  let argv = configured ? parseCommand(configured) : [cli?.exe ?? id];
  let override = configured ? cli.binEnv : null;
  const prefKey = cliPrefKeyOf(id);
  if (!configured && pick && prefKey) {
    const chosen = configuredCliPath(id, { env });
    if (chosen) {
      argv = [expandHome(chosen, home)];
      override = `setting ${prefKey}`;
    }
  }
  let exe = null;
  let automaticSelection = null;
  if (!override) {
    automaticSelection = pick
      ? selectCliExecutable(id, { env, platform, home, cacheDir, probeVersion, node, log, storeQuery, forceProbe })
      : selectFirstCliExecutable(id, { env, platform, home, cacheDir, probeVersion, node, log, storeQuery, forceProbe });
    exe = automaticSelection.path;
  } else {
    exe = argv[0] && findExecutable(argv[0], env, platform);
    // 設定で選んだ実行ファイルが無くなったときは止めず、一番新しい安定版（自動）へ戻す。
    // 環境変数の指定は今までどおり null（起動の都合で書いた値を黙って別のものに替えない）
    if (!exe && pick && override === `setting ${prefKey}`) {
      automaticSelection = selectCliExecutable(id, { env, platform, home, cacheDir, probeVersion, node, log, storeQuery, forceProbe });
      exe = automaticSelection.path;
      logCliOverride(id, `${override} missing; fallback auto`, exe, argv, log);
    } else if (pick && override) logCliOverride(id, override, exe, argv, log);
  }
  const packageName = cli?.npmPackage;
  const resolved = resolveCliArgv(exe, argv.slice(1), { id, packageName, platform, node });
  if (resolved && pick) {
    const selection = automaticSelection?.path && sameExecutablePath(automaticSelection.path, exe, platform)
      ? { path: exe, version: automaticSelection.version ?? null, automatic: true }
      : { path: exe, version: null, automatic: false };
    Object.defineProperty(resolved, 'cliSelection', { value: selection, configurable: true });
  }
  return resolved;
}

export function claudeExecutable() {
  const argv = cliCommand('claude');
  if (!argv) throw new Error(t('cli.claudeNotInstalled'));
  return argv[0] === process.execPath && argv[1] ? argv[1] : argv[0];
}

export function installation(id, options = {}) {
  return { installed: !INSTALL_URLS[id] || updatingFiles.has(id) || Boolean(cliCommand(id, options)), installUrl: INSTALL_URLS[id], ...(installCommandOf(id) ? { installCommand: installCommandOf(id) } : {}) };
}

export function spawnCli(argv, args, options = {}) {
  if (!argv) throw new Error(t('cli.installAgent'));
  const [command, ...prefix] = argv;
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(command)) {
    // 包みの中身を直に起こせるなら cmd.exe を挟まない（保持役と同じ形。木に cmd.exe が残らない）
    const direct = directCommand([command, ...prefix, ...args]);
    if (direct) return spawnChild(direct.command, direct.args, { ...options, windowsHide: true });
    const quote = value => {
      if (/["%\r\n]/.test(value)) throw new Error(t('cli.badArgument'));
      return `"${value}"`;
    };
    return spawnChild([command, ...prefix, ...args].map(quote).join(' '), [], { ...options, shell: true, windowsHide: true });
  }
  return spawnChild(command, [...prefix, ...args], { ...options, windowsHide: true });
}
