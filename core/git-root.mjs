// 作業場所 → git の本体（canonical root）の求め方。claude-connectors-auth.mjs（CLI の projects のキー）と
// 記憶の作業場所（core/memory/store.mjs の ws）が同じ規則を使う。
//   gitRootOf(start, P, io)            … start から上へ .git（ファイルでもフォルダでも）を探した作業ツリーの場所。無ければ null
//   canonicalRoot(root, P, io, platform) … worktree なら本体の作業ツリー、そうでなければ root のまま（CLI の判定の控えめな近似）
//   canonicalWorkspace(cwd, opts)      … 記憶の作業場所。git の外は null、worktree は本体、区切りはスラッシュ・末尾なし
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const realpathJs = promisify(fsSync.realpath);   // コールバック版は JS の実装（fs.promises.realpath は OS の実装で大文字小文字を直す）

/** 既定のファイル操作（試験が差し替える） */
export const GIT_IO = { readFile: fs.readFile, stat: fs.stat, lstat: fs.lstat, realpath: realpathJs };

const DRIVE = /^[A-Za-z]:/;
/** CLI が安全でないとして worktree の解決をやめる参照（NUL・UNC やデバイス・別のドライブ）。CLI の判定の控えめな近似 */
function unsafeRef(ref, base, platform) {
  if (typeof ref !== 'string' || !ref || ref.includes('\0')) return true;
  if (/^[\\/]{2}/.test(ref)) return true;
  return platform === 'win32' && DRIVE.test(ref) && DRIVE.test(base) && ref[0].toLowerCase() !== base[0].toLowerCase();
}

/** ファイルかフォルダがあるか（シンボリックリンクは指す先で見る）。読めなければ無い */
async function isEntry(file, io) {
  try {
    const st = await io.lstat(file);
    const real = st.isSymbolicLink() ? await io.stat(file) : st;
    return real.isDirectory() || real.isFile();
  } catch { return false; }
}

/** 普通のファイルか（シンボリックリンク・特殊なファイル・フォルダ・無いは false） */
async function plainFile(file, io) {
  try { return (await io.lstat(file)).isFile(); } catch { return false; }
}

export async function gitRootOf(start, P, io) {
  let dir = P.resolve(start);
  const top = dir.substring(0, dir.indexOf(P.sep) + 1) || P.sep;
  while (dir !== top) {
    if (await isEntry(P.join(dir, '.git'), io)) return dir;
    const up = P.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
  return (await isEntry(P.join(top, '.git'), io)) ? top : null;
}

/** worktree なら本体の作業ツリーの場所、そうでなければ root のまま */
export async function canonicalRoot(root, P, io, platform) {
  let head;
  try { head = String(await io.readFile(P.join(root, '.git'), 'utf8')).trim(); } catch { return root; }
  try {
    if (!head.startsWith('gitdir:')) return root;
    const ref = head.slice('gitdir:'.length).trim();
    if (unsafeRef(ref, root, platform)) return root;
    const gitDir = P.resolve(root, ref);
    const commonFile = P.join(gitDir, 'commondir');
    if (!(await plainFile(commonFile, io))) return root;
    const common = String(await io.readFile(commonFile, 'utf8')).trim();
    if (unsafeRef(common, gitDir, platform)) return root;
    const commonDir = P.resolve(gitDir, common);
    if (P.resolve(P.dirname(gitDir)) !== P.join(commonDir, 'worktrees')) return root;
    const backFile = P.join(gitDir, 'gitdir');
    if (!(await plainFile(backFile, io))) return root;
    const back = String(await io.readFile(backFile, 'utf8')).trim();
    if (unsafeRef(back, root, platform)) return root;
    if (P.sep === '/' && [root, gitDir, back, commonDir].some(s => s.includes('\\'))) return root;
    if ((await io.realpath(P.resolve(gitDir, back))) !== P.join(await io.realpath(root), '.git')) return root;
    if (P.basename(commonDir) !== '.git') return (await isEntry(P.join(commonDir, '.git'), io)) ? root : commonDir;
    return P.dirname(commonDir);
  } catch { return root; }
}

/** パスをスラッシュ形にする（Windows の \ を / へ。末尾の / は落とす。ルート自体 '/' や 'C:/' は残す） */
export function slashPath(p) {
  const s = String(p).replaceAll('\\', '/');
  return s.length > 1 && !/^[A-Za-z]:\/$/.test(s) ? s.replace(/\/+$/, '') : s;
}

// ---------------------------------------------------------------- git を起こさない repoInfo
//
// readRepoInfo(cwd) は core/git-info.mjs の repoInfo（git rev-parse）と同じ答えを、.git・commondir・config を読むだけで出す。
// 秘密情報と変数を渡す場所の判定はターンの始まりと pleiad_shell のコマンドのたびに走る。Windows の git の起動は
// 起動専用プロセス 1 本に順番待ちになり、混むと 10 秒を超えて、秘密を 1 つも渡せなくなっていた（core/secrets.mjs）。
// 上の canonicalRoot とは別の規則: あちらは Claude CLI の近似、こちらは本物の git の探し方に合わせる。
// 見ないもの: GIT_DIR などの環境変数、safe.directory の所有者の確認、include 先の core.worktree。

// 小さな管理ファイルはサイズ確認と読み取りを並べる。短い読みや長い設定でも末尾を落とさない。
async function readGitFile(file) {
  const handle = await fs.open(file, 'r');
  try {
    const buffer = Buffer.allocUnsafe(8192);
    const [{ bytesRead }, stat] = await Promise.all([handle.read(buffer), handle.stat()]);
    const first = buffer.subarray(0, bytesRead);
    if (bytesRead === stat.size) return first.toString('utf8');
    const rest = await handle.readFile();
    return Buffer.concat([first, rest]).toString('utf8');
  } finally { void handle.close().catch(() => {}); }
}

const REPO_IO = { readFile: readGitFile, stat: fs.stat, realpath: fs.realpath };   // realpath は OS の実装（git と同じく大文字小文字を実物に直す）
const ABSENT = new Set(['ENOENT', 'ENOTDIR', 'EISDIR']);

/** 存在しないときだけ null。それ以外の失敗（EMFILE・EBUSY・EIO など一時的なもの）は投げる: 呼び出し側が「場所が分からない」と扱う */
async function absent(promise) {
  try { return await promise; } catch (e) { if (ABSENT.has(e?.code)) return null; throw e; }
}

/** config の値: 引用符と \ を外し、引用の外の # ; 以降を落とす */
function configValue(raw) {
  let out = '', quoted = false, keep = 0;
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (c === '\\' && i + 1 < raw.length) { const n = raw[++i]; out += n === 'n' ? '\n' : n === 't' ? '\t' : n; keep = out.length; }
    else if (c === '"') { quoted = !quoted; keep = out.length; }
    else if (!quoted && (c === '#' || c === ';')) break;
    else { out += c; if (quoted || !/\s/.test(c)) keep = out.length; }
  }
  return out.slice(0, keep);
}

/** git の config の [core] bare・worktree と [extensions] worktreeConfig だけを into に重ねる */
function readConfig(text, into) {
  let section = '';
  for (let line of String(text ?? '').split('\n')) {
    line = line.trim();
    const head = /^\[([^\]]*)\]\s*(.*)$/.exec(line);
    if (head) { section = head[1].trim().toLowerCase(); line = head[2]; }
    const pair = /^([A-Za-z][A-Za-z0-9-]*)\s*(?:=\s*(.*)|[#;].*)?$/.exec(line);
    if (!pair) continue;
    const key = `${section}.${pair[1].toLowerCase()}`;
    const value = pair[2] === undefined ? null : configValue(pair[2]);
    const truthy = value === null || /^(true|yes|on|[1-9]\d*)$/i.test(value);
    if (key === 'core.bare') into.bare = truthy;
    else if (key === 'core.worktree' && value) into.worktree = value;
    else if (key === 'extensions.worktreeconfig') into.worktreeConfig = truthy;
  }
  return into;
}

/** git のフォルダーなら { commonDir, linked }。HEAD と、本体の objects・refs が揃わなければ null（git の is_git_directory と同じ） */
async function gitDirectory(dir, P, io) {
  const file = P.join(dir, 'HEAD');
  const stat = await absent(io.stat(file));
  if (!stat?.isFile() || stat.size > 4096) return null;
  const [headResult, commonResult] = await Promise.allSettled([
    io.readFile(file, 'utf8'), absent(io.readFile(P.join(dir, 'commondir'), 'utf8')),
  ]);
  if (headResult.status === 'rejected') throw headResult.reason;
  const head = headResult.value;
  if (head === null || !/^(ref:\s*refs\/|[0-9a-f]{40})/.test(String(head))) return null;
  if (commonResult.status === 'rejected') throw commonResult.reason;
  const common = commonResult.value;
  const commonDir = common === null ? dir : P.resolve(dir, String(common).trim());
  const [objects, refs, config] = await Promise.allSettled([
    absent(io.stat(P.join(commonDir, 'objects'))), absent(io.stat(P.join(commonDir, 'refs'))),
    absent(io.readFile(P.join(commonDir, 'config'), 'utf8')),
  ]);
  for (const check of [objects, refs]) {
    if (check.status === 'rejected') throw check.reason;
    if (!check.value?.isDirectory()) return null;
  }
  if (config.status === 'rejected') throw config.reason;
  return { commonDir, linked: common !== null, config: config.value };
}

/** 見つけた git のフォルダーから、作業ツリーの場所を決める。bare は null。here は .git があった場所（git のフォルダーの中にいるときは null） */
async function workTreeInfo(here, gitDir, found, P, io) {
  const config = readConfig(found.config, {});
  if (config.worktreeConfig) readConfig(await absent(io.readFile(P.join(gitDir, 'config.worktree'), 'utf8')), config);
  // 追加の worktree は、本体の config の bare・worktree を受けない（extensions.worktreeConfig があるときは受ける）
  const own = !found.linked || config.worktreeConfig;
  let root = here;
  if (own && config.worktree) root = P.resolve(gitDir, config.worktree);
  else if (own && config.bare) return null;
  if (!root) return null;
  const [actual, git, common] = await Promise.all([root, gitDir, found.commonDir].map(p => io.realpath(p)));
  return { root: slashPath(actual), gitDir: slashPath(git), commonDir: slashPath(common), linked: found.linked };
}

/** cwd の { root, gitDir, commonDir, linked }（core/git-info.mjs の repoInfo と同じ形・同じ答え）。git 管理外・bare・cwd が無いは null */
export async function readRepoInfo(cwd, { platform = process.platform, io = REPO_IO } = {}) {
  if (typeof cwd !== 'string' || !cwd || cwd.includes('\0')) return null;
  const P = platform === 'win32' ? path.win32 : path.posix;
  let dir = await absent(io.realpath(cwd));
  if (dir === null) return null;
  const device = platform === 'win32' ? null : (await absent(io.stat(dir)))?.dev;
  for (;;) {
    const dot = P.join(dir, '.git');
    const entry = await absent(io.stat(dot));
    if (entry?.isFile()) {
      // gitdir: の指し先が壊れていたら、git は上へ探さずに失敗する
      const ref = /^gitdir: (.+?)[\r\n]*$/.exec(String(await absent(io.readFile(dot, 'utf8')) ?? ''))?.[1];
      if (!ref) return null;
      const gitDir = P.resolve(dir, ref);
      const found = await gitDirectory(gitDir, P, io);
      return found ? workTreeInfo(dir, gitDir, found, P, io) : null;
    }
    if (entry?.isDirectory()) {
      const found = await gitDirectory(dot, P, io);
      if (found) return workTreeInfo(dir, dot, found, P, io);
    }
    const inside = await gitDirectory(dir, P, io);   // cwd が bare か .git の中
    if (inside) return workTreeInfo(null, dir, inside, P, io);
    const up = P.dirname(dir);
    if (up === dir) return null;
    if (device != null && (await absent(io.stat(up)))?.dev !== device) return null;   // ファイルシステムの境は越えない（git と同じ）
    dir = up;
  }
}

/** 作業場所 cwd の git の本体（canonical root。スラッシュ形・末尾なし）。git の外・読めない・空は null */
export async function canonicalWorkspace(cwd, { platform = process.platform, io = GIT_IO } = {}) {
  if (typeof cwd !== 'string' || !cwd.trim() || cwd.includes('\0')) return null;
  const P = platform === 'win32' ? path.win32 : path.posix;
  let original;
  try { original = await io.realpath(cwd); } catch { original = cwd; }
  if (!P.isAbsolute(original)) return null;
  const root = await gitRootOf(original, P, io);
  if (!root) return null;
  return slashPath(await canonicalRoot(root, P, io, platform));
}
