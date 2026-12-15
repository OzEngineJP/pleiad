// worktree（git worktree）の git 呼び出し。core/git-info.mjs の読み取り・隠し ref の土台に乗る。
//
// 作る・消す・ブランチを消すは、Pleiad が決めた形（ブランチ pleiad/<id>）のものだけ。強制の削除（worktree remove --force・branch -D）は持たない。
// 失敗は例外にせず { ok: false, error } を返す（呼び出し側が巻き戻す）。誤った引数（呼び出し側の誤り）だけ投げる。
import { ARCHIVE_PREFIX, commitTree, deleteRefs, execGit, headCommit, readGit, refSession, snapshotTree, updateRef } from './git-info.mjs';

const slash = (p) => String(p ?? '').replaceAll('\\', '/');
const BRANCH_RE = /^pleiad\/[a-z0-9][a-z0-9-]{1,30}$/;
export const isPleiadBranch = (b) => BRANCH_RE.test(String(b ?? ''));

/** `git worktree list --porcelain` → [{ path, head, branch, detached, locked, prunable, bare }]。path は / 区切り */
export function parseWorktreeList(text) {
  const list = [];
  let cur = null;
  for (const line of String(text ?? '').split('\n')) {
    if (line.startsWith('worktree ')) { cur = { path: slash(line.slice(9).trim()), head: null, branch: null, detached: false, locked: false, prunable: false, bare: false }; list.push(cur); }
    else if (!cur) continue;
    else if (line.trim() === 'bare') cur.bare = true;
    else if (line.startsWith('HEAD ')) cur.head = line.slice(5).trim();
    else if (line.startsWith('branch ')) cur.branch = line.slice(7).trim().replace(/^refs\/heads\//, '');
    else if (line === 'detached') cur.detached = true;
    else if (line.startsWith('locked')) cur.locked = true;
    else if (line.startsWith('prunable')) cur.prunable = true;
  }
  return list;
}

/** 登録されている worktree の一覧。失敗は null（場所が BUSY・REST のときも。呼び出し側は、分からないものは触らない扱いにしている） */
export async function worktreeList(root) {
  const r = await execGit(root, ['worktree', 'list', '--porcelain'], { guarded: true });
  return r.ok ? parseWorktreeList(r.stdout) : null;
}

/** startPoint のコミットからブランチ付きで worktree を作る */
export async function worktreeAdd(root, { path: dir, branch, startPoint }) {
  if (!isPleiadBranch(branch) || !dir || !/^[0-9a-f]{40,64}$/.test(String(startPoint ?? ''))) throw new Error('git: worktree add needs a pleiad/ branch, a path and a commit');
  const r = await execGit(root, ['worktree', 'add', '--quiet', '-b', branch, dir, startPoint], { timeout: 120_000 });
  return { ok: r.ok, error: r.ok ? null : (r.stderr || r.stdout).trim().slice(0, 500) };
}

/** worktree を消す。強制しない（未コミット・未追跡・ロックがあれば git が断る）。busy はほかのプロセスが掴んでいるとき（やり直せば通ることがある） */
export async function worktreeRemove(root, dir) {
  if (!dir) throw new Error('git: worktree remove needs a path');
  const r = await execGit(root, ['worktree', 'remove', dir], { timeout: 120_000 });
  const error = r.ok ? null : (r.stderr || r.stdout).trim().slice(0, 500);
  return { ok: r.ok, error, busy: !r.ok && /permission denied|device or resource busy|used by another process|being used|EBUSY|unable to access|Directory not empty/i.test(error ?? '') };
}

/** 登録だけ残ってフォルダーの無い worktree を外す */
export async function worktreePrune(root) {
  return (await execGit(root, ['worktree', 'prune'])).ok;
}

/** ブランチの先頭（無ければ null） */
export async function branchTip(root, branch) {
  const r = await readGit(root, ['rev-parse', '--verify', '-q', `refs/heads/${branch}`]);
  return r.ok && r.stdout.trim() ? r.stdout.trim() : null;
}

/** ブランチを消す（-d。今の HEAD か upstream に取り込み済みのときだけ git が消す）。消せたか */
export async function branchDelete(root, branch) {
  if (!isPleiadBranch(branch)) throw new Error('git: only pleiad/ branches');
  return (await execGit(root, ['branch', '-d', branch])).ok;
}

/**
 * 先頭が別のコミット（取り込み先のブランチ・退避の隠し ref）から辿れるブランチだけ、名前を外す（branch -D の代わり。コミットは辿れるまま残る）。
 * `branch -d` は今の HEAD にしか照らさないので、取り込み先が別のブランチのときの片付けに使う。tip が container の祖先でなければ何もしない
 */
export async function branchDeleteContained(root, branch, tip, container) {
  if (!isPleiadBranch(branch) || !tip || !container) return false;
  if ((await isAncestor(root, tip, container)) !== true) return false;
  return branchDeleteRef(root, branch, tip);
}

/** 今の先頭が tip と同じときだけ、ブランチの参照を外す。cherry で取り込み済みと確かめた後の片付けに使う */
export async function branchDeleteRef(root, branch, tip) {
  if (!isPleiadBranch(branch) || !tip) return false;
  return (await execGit(root, ['update-ref', '-d', `refs/heads/${branch}`, tip])).ok;
}

/**
 * 退避を撮って検証した後の「退避して消す」だけが使う強制の削除（worktree remove --force）。
 * 今の作業ツリーが退避と同じ tree であることを確かめてからでないと呼ばない（呼び出し側 core/worktrees.mjs の archive）
 */
export async function worktreeRemoveForced(root, dir) {
  if (!dir) throw new Error('git: worktree remove needs a path');
  const r = await execGit(root, ['worktree', 'remove', '--force', dir], { timeout: 120_000 });
  const error = r.ok ? null : (r.stderr || r.stdout).trim().slice(0, 500);
  return { ok: r.ok, error, busy: !r.ok && /permission denied|device or resource busy|used by another process|being used|EBUSY|unable to access|Directory not empty/i.test(error ?? '') };
}

/** コミットの tree（読めなければ null） */
export async function treeOf(root, commit) {
  const r = await readGit(root, ['rev-parse', '--verify', '-q', `${commit}^{tree}`]);
  return r.ok && r.stdout.trim() ? r.stdout.trim() : null;
}

/** a が b の祖先（同じコミットを含む）か。コミットが読めないなどの失敗は null */
export async function isAncestor(root, a, b) {
  if (!a || !b) return null;
  const r = await readGit(root, ['merge-base', '--is-ancestor', a, b]);
  if (r.ok) return true;
  return r.code === 1 ? false : null;
}

/** from..to のコミット数。失敗は null */
export async function countCommits(root, from, to = 'HEAD') {
  const r = await readGit(root, ['rev-list', '--count', `${from}..${to}`]);
  return r.ok ? Number(r.stdout.trim()) || 0 : null;
}

/** コミットの hash（40 桁か 64 桁の 16 進）か、refs/heads/・refs/remotes/ の完全な名前。オプションに化けない形だけ（rev-list へ渡す前の確かめ） */
const SAFE_REV = /^(?:[0-9a-f]{40}|[0-9a-f]{64}|refs\/(?:heads|remotes)\/[^\s\\~^:?*[\]-][^\s\\~^:?*[\]]*)$/;
export const isSafeRev = (rev) => typeof rev === 'string' && SAFE_REV.test(rev) && !rev.includes('..') && !rev.includes('@{') && !rev.endsWith('/') && !rev.endsWith('.lock');

/**
 * リモート追跡ブランチの一覧と、branch（ローカルのブランチ名）の upstream を 1 本の for-each-ref で読む。
 * 戻り: { remotes: [{ ref, oid }]（`<remote>/HEAD` の別名は除く）, upstream: 'refs/remotes/…' | null }。読めなければ null
 */
export async function remoteRefs(root, branch = null) {
  const patterns = ['refs/remotes', ...(branch && isSafeRev(`refs/heads/${branch}`) ? [`refs/heads/${branch}`] : [])];
  const r = await readGit(root, ['for-each-ref', '--format=%(objectname) %(refname) %(upstream)', ...patterns]);
  if (!r.ok) return null;
  const remotes = [];
  let upstream = null;
  for (const line of r.stdout.split('\n')) {
    const [oid, ref, up] = line.trim().split(' ');
    if (!oid || !ref) continue;
    if (ref.startsWith('refs/heads/')) { if (up && isSafeRev(up)) upstream = up; continue; }
    if (!/\/HEAD$/.test(ref) && isSafeRev(ref)) remotes.push({ ref, oid });
  }
  return { remotes, upstream };
}

/** tip を含むリモート追跡ブランチ（`for-each-ref --contains`）。[{ ref, oid }]。読めなければ null */
export async function remotesContaining(root, tip) {
  if (!/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(String(tip ?? ''))) return null;
  const r = await readGit(root, ['for-each-ref', '--contains', tip, '--format=%(objectname) %(refname)', 'refs/remotes']);
  if (!r.ok) return null;
  return r.stdout.split('\n').map(line => line.trim().split(' ')).filter(([oid, ref]) => oid && ref && !/\/HEAD$/.test(ref)).map(([oid, ref]) => ({ ref, oid }));
}

/** a と b の分岐点（無ければ・失敗は null） */
export async function mergeBase(root, a, b) {
  const r = await readGit(root, ['merge-base', a, b]);
  return r.ok && r.stdout.trim() ? r.stdout.trim() : null;
}

/**
 * tip から辿れて、from のどれからも辿れないコミットの数（`rev-list --count tip --not from...`）。0 なら tip は from のどれかの祖先（同じコミットを含む）。
 * isAncestor を from ごとに呼ぶ代わりに 1 本で済ませる（Windows は git の起動が主スレッドを止める）。
 * from に 'HEAD' を含めると、root（cwd）の HEAD を指す。解決できない名前・コミットが 1 つでもあれば git が失敗するので null（呼び出す側は個別の確かめに戻る）。
 * remotes: true なら、すべてのリモート追跡ブランチ（`--remotes`）も from に加える（どこにも無いコミットがあるかを 1 本で確かめる）。
 * 数が違う形（from が無い・hash でも refs/heads/ でも HEAD でもない）は起こさず null
 */
export async function countUnreachable(root, tip, from, { remotes = false } = {}) {
  const safe = (rev) => rev === 'HEAD' || isSafeRev(rev);
  if (!safe(tip) || tip === 'HEAD' || !Array.isArray(from) || !from.length || !from.every(safe)) return null;
  const r = await readGit(root, ['rev-list', '--count', tip, '--not', ...from, ...(remotes ? ['--remotes'] : [])]);
  if (!r.ok) return null;
  const n = Number(r.stdout.trim());
  return Number.isInteger(n) && n >= 0 ? n : null;
}

/**
 * `git cherry <upstream> <tip> <base>`。base 以降のコミットが upstream に同じパッチで入っているか。
 * 戻り: { merged, marks }。merged は行がすべて '-'（または対象が無い）。upstream が無い・git が失敗したときは null。
 */
export async function cherryMerged(root, tip, base, upstream) {
  const safe = (rev) => rev === 'HEAD' || isSafeRev(rev);
  if (![tip, base, upstream].every(safe)) return null;
  const r = await readGit(root, ['cherry', upstream, tip, base]);
  if (!r.ok) return null;
  const marks = r.stdout.split('\n').map(line => line.trim()).filter(Boolean);
  return { merged: marks.every(line => line.startsWith('- ')), marks };
}

/** .gitignore で無視される、git に載っていないファイル・フォルダー（-z。読めなければ null）。temporary/ の中だけは release-notes.md の例外を見るため展開する */
export async function ignoredFiles(dir) {
  const r = await readGit(dir, ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z']);
  if (!r.ok) return null;
  const paths = r.stdout.split('\0').filter(Boolean);
  if (!paths.includes('temporary/')) return paths;
  const temporary = await readGit(dir, ['ls-files', '--others', '--ignored', '--exclude-standard', '-z', '--', 'temporary']);
  if (!temporary.ok) return null;
  return [...paths.filter((p) => p !== 'temporary/'), ...temporary.stdout.split('\0').filter(Boolean)];
}

/** 退避の隠し ref を作る（作業ツリー全体の撮影。親は worktree の HEAD なので、ブランチを消してもコミットは辿れる）。失敗は null */
export async function archiveWorktree(worktreeDir, root, id, stamp, meta = {}, { extra = null, skipped = null } = {}) {
  // extra: .gitignore で無視されているが退避に含めるファイル。skipped: 大きすぎて含めなかったもの（名前だけ本文に残す）
  const tree = await snapshotTree(worktreeDir, { extra });
  if (!tree) return null;
  const parent = await headCommit(worktreeDir);
  // 作り直し（restore）に要る控えをコミットの本文に残す（台帳が消えた後も、退避だけで元に戻せる）
  const body = [...Object.entries(meta).filter(([, v]) => v != null && v !== '').map(([k, v]) => `${k}: ${String(v).replace(/\s+/g, ' ')}`),
    ...(skipped?.length ? [`skipped-ignored: ${skipped.length}`, ...skipped.slice(0, 50).map((p) => `  ${String(p).replace(/\s+/g, ' ')}`)] : [])].join('\n');
  const commit = await commitTree(worktreeDir, tree, parent, `pleiad worktree archive\n\n${body}`);
  if (!commit) return null;
  const ref = `${ARCHIVE_PREFIX}${refSession(id)}/${stamp}`;
  return (await updateRef(root, ref, commit)) ? { ref, commit } : null;
}

/** 退避の控え（コミットの本文の `key: value` の行）。読めなければ null */
export async function archiveMeta(root, commit) {
  const r = await readGit(root, ['log', '-1', '--format=%B', commit]);
  if (!r.ok) return null;
  const meta = {};
  for (const line of r.stdout.split('\n')) { const m = /^([a-zA-Z]+): (.*)$/.exec(line); if (m) meta[m[1]] = m[2]; }
  return meta;
}

/** 退避の隠し ref の一覧 [{ ref, id, commit, at }] */
export async function listArchiveRefs(root) {
  const r = await readGit(root, ['for-each-ref', '--format=%(refname)%00%(objectname)%00%(committerdate:unix)', ARCHIVE_PREFIX]);
  if (!r.ok) return [];
  const out = [];
  for (const line of r.stdout.split('\n')) {
    const [ref, commit, at] = line.split('\0');
    const m = /^refs\/pleiad\/archive\/([^/]+)\/(.+)$/.exec(ref ?? '');
    if (m) out.push({ ref, id: m[1], commit, at: Number(at) * 1000 });
  }
  return out;
}

/** 古い退避を消す */
export async function pruneArchiveRefs(root, maxAgeMs, now = Date.now()) {
  return deleteRefs(root, (await listArchiveRefs(root)).filter((r) => now - r.at > maxAgeMs).map((r) => r.ref));
}
