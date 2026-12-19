// worktree（git worktree）の台帳・作成・片付け。
//
//   - 作るのは、人が明示したときか委譲で isolate: true が指定されたときだけ（判定は core/server.mjs）。画面から任意のパスを受けない:
//     置き場は <リポジトリの親>/<リポジトリ名>.pleiad/<短い id>、ブランチは pleiad/<短い id>、ベースは今の HEAD。依存（node_modules など）は張らない
//   - 台帳（<データ置き場>/worktrees.json）に「作成中」を書いてから作り、途中で落ちたら巻き戻す（起動時に reconcile で台帳と git worktree list を突き合わせる）
//   - 片付け（settle）: 変更なし → 消す / 元のブランチへ取り込み済み → 消す / 未取り込み → 残す。状態が分からない・使っているものがある → 消さない。
//     消す前に中の ReparsePoint（ジャンクション・シンボリックリンク）を全部列挙してリンクだけを外し（リンク先を辿らない）、外せなければ中止する。
//     消す前にフォルダーを一時の名前へ rename して戻し、掴まれていない（cwd が中に無い）ことを確かめてから git を呼ぶ。
//     Windows で掴まれたまま `git worktree remove` を呼ぶと、中身と登録を消してから落ちてフォルダーとブランチだけ残るので、
//     登録が外れていれば続きを自分で消しきる。フォルダーだけ残ったら台帳に leftover の印を付け、settle のたびに消し直す。
//     消せなかったら台帳に失敗の回数（removeFailures）と次に試す時刻（retryAt）を残し、自動の片付け（sweep・起動時の reconcile）は
//     間を延ばしながら（REMOVE_BACKOFF_MS）待ち、使い切ったら（retryAt: null）もう試さない。人が頼んだ片付け（settle を直接呼ぶ経路）は今までどおり試す。
//     片付けの失敗（試した回数ごとのエラー）とブランチの残りは <データ置き場>/worktrees.log（追記）と台帳の lastError・removeAttempts に残す。
//     強制の削除（--force・branch -D）は使わない。例外は「退避して消す」だけ（退避の隠し ref を撮って検証した後。archive）
//   - 台帳の外（子・bot が git worktree add で直接作ったもの）は、未コミットなし・取り込み済み・使っているものなし・3 日触られていないの 4 条件が
//     全部揃ったときだけ sweepStrays が消す（24 時間に 1 回・ブランチは残す・lock・サブモジュール・bare・本体は触らない）
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { setImmediate as yieldToEventLoop } from 'node:timers/promises';
import * as git from './git-info.mjs';
import * as wt from './git-worktree.mjs';
import { writeAtomic } from './atomic-file.mjs';
import { WORKTREE_ID_RE } from './legacy-names.mjs';

const slash = (p) => String(p ?? '').replaceAll('\\', '/');
const trimEnd = (p) => slash(p).replace(/\/+$/, '');
const fold = (p) => trimEnd(p).toLowerCase();
export const sameDir = (a, b) => Boolean(a) && Boolean(b) && fold(a) === fold(b);
/** dir が parent の中（同じ場所を含む）か */
export const insideDir = (dir, parent) => {
  if (!dir || !parent) return false;
  const d = fold(dir), p = fold(parent);
  return d === p || d.startsWith(`${p}/`);
};

/** 退避を残す期間（隠し ref） */
export const ARCHIVE_KEEP_MS = 90 * 24 * 60 * 60 * 1000;
const ARCHIVE_SWEEP_MS = 24 * 60 * 60 * 1000;
/** 台帳の外の作業場所を自動で片付けるまでの、HEAD もファイルも触られていない時間（作ったばかりで変更の無いものも「取り込み済み・変更なし」に見えるので、時間でも守る） */
export const STRAY_IDLE_MS = 3 * 24 * 60 * 60 * 1000;
/** 台帳の外の点検をやり直す間隔（リポジトリごと・作業場所ごと。片付け本体は 3 分おきに走るので、そのたびには見ない） */
export const STRAY_CHECK_MS = 24 * 60 * 60 * 1000;
/** 1 回の片付けで点検する、台帳の外の作業場所の数（残りは次の回） */
const STRAYS_PER_SWEEP = 12;
/** 触られた時刻を見る、作業場所の直下の項目の数の上限 */
const STRAY_TOP_ENTRIES_MAX = 500;
const STRAY_ID_HEX = 8;
const REMOVE_RETRY_MS = [200, 500, 1000, 2000];
const LINK_WALK_LIMIT_MS = 120_000;
/** 作ったばかりのものを、使われていない（予約の前）と見て自動で消さない時間 */
const NEW_GRACE_MS = 60_000;
/** rename の確かめで使う一時の名前の語尾（落ちても分かるよう、フォルダー名から決まる） */
const PROBE_SUFFIX = '.pleiad-removing';
/** 片付けの出来事の記録（worktrees.log）の大きさの上限。超えたら新しい半分だけ残す */
const LOG_MAX_BYTES = 64 * 1024;
/** 自動の片付け 1 回ごとの集計（worktree-sweeps.log）の大きさの上限。超えたら新しい半分だけ残す（1 行 約 250 バイト） */
const SWEEP_LOG_MAX_BYTES = 48 * 1024;
/** 台帳に残す、消す呼び出し 1 回分のエラーの数 */
const ATTEMPTS_KEEP = 5;
/**
 * 消すのに失敗した後、自動の片付け（sweep）が次に試すまでの待ち（n 回目の失敗の後に [n-1]）。使い切ったら（この数 + 1 回の失敗で）自動ではやめ、
 * 人が頼んだ片付け（discard・退避・子の完了など settle を直接呼ぶ経路）だけが試す。掴んでいるもの（開いたままのエディター・端末）が
 * 閉じられるのを、パネルの片付けの間隔（5 分）→ 同じ作業の間（1 時間）→ 同じ日（6 時間）→ 翌日（24 時間）で待つ。それでも消えないものは
 * 長く掴まれたままで、試すたびに git などを十数回起こして主スレッドを止める（Windows の CreateProcess は同期）だけになる
 */
export const REMOVE_BACKOFF_MS = [5 * 60_000, 60 * 60_000, 6 * 60 * 60_000, 24 * 60 * 60_000];

/** 退避の時刻の印（ref の名前に使う。20261003T031500Z） */
export const archiveStamp = (ms) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');

/**
 * 無視されたファイルのうち、消しても利用者の成果物にならないものか。
 * 依存（node_modules）とビルドの生成物・キャッシュだけ。temporary/ の下は利用者のメモや検証の出力が入るので、これに当たらないものは
 * 片付けで消す前に退避（隠し ref）へ含める（planIgnored）。リリースの作業が毎回作り直す temporary/release-notes.md だけ例外にする。
 */
export const disposableIgnoredFile = (file) => {
  const p = String(file ?? '').replace(/^\/+/, '');
  if (p === 'temporary/release-notes.md') return true;
  const parts = p.split('/').filter(Boolean);
  const dirs = p.endsWith('/') ? parts : parts.slice(0, -1);
  if (dirs.includes('node_modules')) return true;
  // 道具が入れ直し・作り直しで必ず同じものを戻す、どの言語・道具でも中身が決まっている置き場だけ（Issue #728）。
  //   __pycache__・.pytest_cache・.mypy_cache・.ruff_cache: Python と検査の道具の写し（ソースから作り直される）
  //   .venv: Python の依存（node_modules と同じく、ロックファイルから入れ直せる）
  //   .next（.next-*・.next_* を含む）・.turbo・.svelte-kit・.nuxt・.parcel-cache: フロントのビルドの写し
  //   .terraform: provider のプラグイン（状態のファイル terraform.tfstate はこの外に置かれる）
  //   test-results: 試験の道具が毎回消して作り直す出力
  // .cache・coverage・build・*.log・playwright-report は、利用者が残したい中身や手で置いたものが入りうるので数えない
  if (dirs.some((part) => DISPOSABLE_DIRS.has(part) || /^\.next[-_]/.test(part))) return true;
  const name = p.endsWith('/') ? '' : parts.at(-1) ?? '';
  // パッケージマネージャーが落ちたときの記録と、TypeScript の差分ビルドの印（どちらも次の実行で作り直される）
  if (/-debug\.log$/.test(name) || name === 'yarn-error.log' || name.endsWith('.tsbuildinfo')) return true;
  // output/・.playwright-cli/ は可視化や撮った画面が入りうるので、生成物として残す
  if (['dist', '.vite', 'out', 'dist-desktop', '_site'].includes(dirs[0])) return true;
  return p.startsWith('web/generated/');
};
// dist・.vite・.astro・.gradle・.task-npm-cache・_cacache も、どの深さにあっても道具が作り直す出力・キャッシュ（web/dist・site/docs/.astro・mobile/android/.gradle・子の npm のキャッシュ）
const DISPOSABLE_DIRS = new Set(['__pycache__', '.pytest_cache', '.mypy_cache', '.ruff_cache', '.venv', '.next', '.turbo', '.svelte-kit', '.nuxt', '.parcel-cache', '.terraform', 'test-results',
  'dist', '.vite', '.astro', '.gradle', '.task-npm-cache', '_cacache']);

// 取り込み済みの作業場所が溜まらないように、上限を超えた分は退避の本文に名前だけ残す。
const IGNORED_FILE_MAX_BYTES = 2 * 1024 * 1024;
const IGNORED_TOTAL_MAX_BYTES = 64 * 1024 * 1024;
const IGNORED_FILES_MAX = 5000;
const IGNORED_WALK_MAX = 50000;
/** 自動で消せない無視された生成物（調べたパスをそのまま返す） */
export const blockedIgnoredFiles = (files) => (files ?? []).filter((file) => !disposableIgnoredFile(file));

/**
 * dir の中の ReparsePoint（Windows のジャンクション・シンボリックリンク。ほかは symlink）を全部列挙する。リンクの先は辿らない。
 * 列挙は dir の中だけ。読めないフォルダーがあれば ok: false（外せないまま消さない）
 */
export async function findLinks(dir, { io = fs, deadline = Date.now() + LINK_WALK_LIMIT_MS } = {}) {
  const links = [];
  const stack = [dir];
  while (stack.length) {
    if (Date.now() > deadline) return { ok: false, links, error: 'timeout' };
    const cur = stack.pop();
    let entries;
    try { entries = await io.readdir(cur, { withFileTypes: true }); }
    catch (e) { return { ok: false, links, error: `readdir ${cur}: ${e?.code ?? e}` }; }
    for (const entry of entries) {
      const full = path.join(cur, entry.name);
      if (entry.isSymbolicLink()) { links.push(full); continue; }
      if (entry.isDirectory()) { stack.push(full); continue; }
      // Dirent が種類を返さない FS（まれ）は lstat で確かめる
      if (!entry.isFile()) {
        const st = await io.lstat(full).catch(() => null);
        if (st?.isSymbolicLink()) links.push(full);
        else if (st?.isDirectory()) stack.push(full);
      }
    }
  }
  return { ok: true, links };
}

/** リンクだけを外す（先の中身には触れない）。Windows のジャンクションは unlink か rmdir のどちらかで外れる。外した後に残っていれば失敗 */
export async function removeLink(link, { io = fs } = {}) {
  try { await io.unlink(link); }
  catch (e) {
    if (!['EPERM', 'EISDIR', 'EACCES', 'ENOTDIR'].includes(e?.code)) throw e;
    await io.rmdir(link);
  }
  const left = await io.lstat(link).then(() => true, () => false);
  if (left) throw Object.assign(new Error(`link still exists: ${link}`), { code: 'ELINKLEFT' });
}

/** dir の中のリンクを全部外す。外せなければ ok: false（呼び出し側は消さずに中止する） */
export async function unlinkAll(dir, opts = {}) {
  const found = await findLinks(dir, opts);
  if (!found.ok) return { ok: false, error: found.error, removed: [] };
  const removed = [];
  for (const link of found.links) {
    try { await removeLink(link, opts); removed.push(link); }
    catch (e) { return { ok: false, error: `unlink ${link}: ${e?.code ?? e}`, removed }; }
  }
  return { ok: true, removed };
}

/**
 * 子の作業のメモ（一回きりのスクリプト・ログ・途中の出力）の置き場。worktree の隣の <id>.tmp で、worktree と一緒に消える（Issue #728）。
 * worktree の中に置くと未追跡のファイルになって片付けを止め、置き場（<repo>.pleiad）の直下に置くと誰も消さない
 */
export const tmpDirOf = (entry) => `${trimEnd(entry.path)}.tmp`;

/** 画面・エージェントへ返す形（台帳の中の秘密は無いが、内部の状態は出さない） */
export const publicEntry = (e) => ({
  id: e.id, branch: e.branch, path: e.path, origin: e.origin, root: e.root, baseBranch: e.baseBranch ?? null, purpose: e.purpose,
  sessionId: e.sessionId ?? null, parentSessionId: e.parentSessionId ?? null, taskId: e.taskId ?? null, createdAt: e.createdAt, kept: Boolean(e.kept), state: e.state,
  tmp: e.path ? tmpDirOf(e) : null,
});

/** 取り込み済みかを gh で確かめ直すまでの間（取り込まれていない答えだけ。取り込み済みの答えは、同じ先頭のあいだずっと使う） */
export const PR_RECHECK_MS = 6 * 60 * 60 * 1000;
/** 自動の片付け 1 回で gh を起こす上限（1 本 最大 15 秒。残りは次の回か、人が頼んだ片付けで確かめる） */
export const PR_LOOKUPS_PER_SWEEP = 5;
const HASH_RE = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

/**
 * 既定の PR の確かめ: tip を先頭（headRefOid）に持つ、取り込み済み（merged）の PR があるか。
 * squash・rebase で取り込まれた PR は、コミットが作り直されて祖先の判定にも cherry にも掛からない。先頭が同じ PR が取り込まれていれば、
 * その先頭のコミットは PR を通して取り込み先に入っている。gh が無い・失敗した・ログインしていないときは null（分からない = 残す）
 */
export async function lookupMergedPr({ root, tip }) {
  if (!HASH_RE.test(String(tip ?? ''))) return null;
  try {
    const { runGh } = await import('./git-prs.mjs');
    const out = await runGh(['pr', 'list', '--state', 'merged', '--search', tip, '--json', 'number,headRefOid', '--limit', '20'], { cwd: root });
    const list = JSON.parse(out);
    if (!Array.isArray(list)) return null;
    const hit = list.find((pr) => pr?.headRefOid === tip);
    return hit ? { merged: true, number: Number(hit.number) || null } : { merged: false };
  } catch { return null; }
}

/**
 * @param {object} o
 * @param {string} o.dataDir 台帳（worktrees.json）の置き場
 * @param {(entry) => Promise<{ busy: string[], attached: { sessionId: string, kind: string }[] }>} [o.users] 使っているもの。
 *   busy は走っているターン・シェル・委譲の子（あれば消さない）、attached は cwd（予約を含む）がその中の会話
 * @param {(entry, sessionIds: string[]) => Promise<void>} [o.release] 消す前に、会話の cwd を元の場所へ戻す
 * @param {(entry) => Promise<unknown>} [o.unhold] 消す直前に、その中を cwd に持つプロセス（外部 MCP など）を畳む（Windows で cwd が掴まれていると消せない。Issue #142）
 * @param {boolean} [o.disabled] 作らない（create は reason: 'disabled'）。テストのサーバーが開発中のリポジトリに作業場所を残さないため（PLEIAD_WORKTREES=off）
 */
export function createWorktrees({ dataDir, users = async () => ({ busy: [], attached: [] }), release = async () => {}, unhold = async () => {}, now = Date.now, io = fs,
  disabled = false, retryMs = REMOVE_RETRY_MS, backoffMs = REMOVE_BACKOFF_MS, graceMs = NEW_GRACE_MS, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), archiveKeepMs = ARCHIVE_KEEP_MS, log = () => {},
  // 消す git の呼び出し（テストが「掴まれている」を差し込む）
  remove = wt.worktreeRemove, removeForced = wt.worktreeRemoveForced, pruneArchives = wt.pruneArchiveRefs,
  // squash で取り込まれた PR の確かめ（試験は gh の代わりを差し込む）。リモートの無いリポジトリでは呼ばない
  prLookup = lookupMergedPr, prRecheckMs = PR_RECHECK_MS, prLookupsPerSweep = PR_LOOKUPS_PER_SWEEP,
  // 台帳の外の作業場所の自動の片付け（sweepStrays）。触られていない時間・点検をやり直す間隔・1 回に点検する数
  strayIdleMs = STRAY_IDLE_MS, strayCheckMs = STRAY_CHECK_MS, straysPerSweep = STRAYS_PER_SWEEP } = {}) {
  const file = path.join(dataDir, 'worktrees.json');
  const logFile = path.join(dataDir, 'worktrees.log');
  const sweepLogFile = path.join(dataDir, 'worktree-sweeps.log');
  let entries = null;          // id -> entry
  let chain = Promise.resolve();
  const busyIds = new Set();   // 作成・片付けの途中の id（同じものを二重に動かさない）
  /** id → { key, at }。前の回に未取り込みと確かめたときのファイルの印。PR の答えが古くなる（prRecheckMs）と外す */
  const retained = new Map();
  /** 台帳に無い、Pleiad の形の作業場所（<repo>.pleiad/pleiad-xxxx）。id → { id, path, repoDir, registered, branch }。自動では消さない */
  const strays = new Map();
  const looseSeen = new Map();
  /**
   * 自動の片付け（settle の auto）が 1 つの作業場所をどう済ませたかの累計。本番で「点検を省けているか」を読むためのもの（stats() と worktree-sweeps.log）。
   *   retainedHit: 前の回から何も動いていないので、git を起こさずに残した / leanKept: 1 本の rev-list で未取り込みと確かめて残した
   *   inspected: 全部の点検（status など数本）に進んだ / noStamp: ファイルの印が取れない形（reftable など）で、省略が使えなかった
   *   backoff: 消すのに失敗した後の待ちで飛ばした
   */
  const stats = { sweeps: 0, considered: 0, retainedHit: 0, leanKept: 0, inspected: 0, noStamp: 0, backoff: 0 };
  /** 台帳の外の自動の点検の覚え（メモリだけ。起動のたびに 1 回は見直す）: 作業場所 → 点検した時刻 / リポジトリ → 全部見終えた時刻 / 作業場所 → 残した理由 / コミット → PR の答え */
  const strayCheckedAt = new Map();
  const straySweptAt = new Map();
  const strayKept = new Map();
  const strayPrs = new Map();
  let strayRunning = false;
  const archiveSweptAt = new Map();
  const archiveQueued = new Set();
  let archiveQueue = Promise.resolve();

  /** 台帳の読み書きを 1 本に並べる */
  const serial = (work) => { const next = chain.then(work, work); chain = next.catch(() => {}); return next; };
  async function load() {
    if (entries) return entries;
    try {
      const v = JSON.parse(await io.readFile(file, 'utf8'));
      entries = v && typeof v === 'object' && v.entries && typeof v.entries === 'object' ? v.entries : {};
    } catch { entries = {}; }
    return entries;
  }
  async function save() {
    await io.mkdir(dataDir, { recursive: true });
    await writeAtomic(file, JSON.stringify({ version: 1, entries }, null, 2), { io });
  }
  const mutate = (fn) => serial(async () => { await load(); const r = await fn(entries); await save(); return r; });

  /** 台帳の形が Pleiad の決めたもの（置き場・ブランチ）か。外れていれば消す操作はしない */
  function owned(e) {
    if (!e || !WORKTREE_ID_RE.test(e.id ?? '') || e.branch !== `pleiad/${e.id}` || !e.repoDir || !e.path) return false;
    return sameDir(e.path, `${path.dirname(slash(e.repoDir))}/${path.basename(slash(e.repoDir))}.pleiad/${e.id}`);
  }

  async function exists(p) { return (await io.stat(p).catch(() => null))?.isDirectory() === true; }
  /** worktree の直下に .git（ファイルかフォルダー）があるか。git は消しにかかるとき先にこれを消すので、無ければ半分消えた形の印 */
  async function hasGitDir(dir) { return (await io.stat(path.join(dir, '.git')).catch(() => null)) != null; }

  /** 片付けの出来事をデータ置き場のログに残す（追記だけ。失敗しても止めない） */
  async function writeLog(event) {
    try {
      await io.mkdir(dataDir, { recursive: true });
      await io.appendFile(logFile, `${JSON.stringify({ at: new Date().toISOString(), ...event })}\n`);
      const st = await io.stat(logFile).catch(() => null);
      if (st && st.size > LOG_MAX_BYTES) {
        const text = await io.readFile(logFile, 'utf8');
        const cut = text.indexOf('\n', Math.ceil(text.length / 2));
        await io.writeFile(logFile, cut >= 0 ? text.slice(cut + 1) : '');
      }
    } catch { /* 記録の失敗で片付けは止めない */ }
  }

  /** 自動の片付け 1 回分の集計を worktree-sweeps.log に 1 行（追記だけ。長くなったら新しい半分だけ残す。失敗しても止めない） */
  async function writeSweepLog(summary) {
    try {
      await io.mkdir(dataDir, { recursive: true });
      await io.appendFile(sweepLogFile, `${JSON.stringify({ at: new Date().toISOString(), ...summary })}\n`);
      const st = await io.stat(sweepLogFile).catch(() => null);
      if (st && st.size > SWEEP_LOG_MAX_BYTES) {
        const text = await io.readFile(sweepLogFile, 'utf8');
        const cut = text.indexOf('\n', Math.ceil(text.length / 2));
        await io.writeFile(sweepLogFile, cut >= 0 ? text.slice(cut + 1) : '');
      }
    } catch { /* 記録の失敗で片付けは止めない */ }
  }

  const probeName = (dir) => `${trimEnd(dir)}${PROBE_SUFFIX}`;

  /**
   * git を呼ぶ前の確かめ: フォルダーを一時の名前へ rename して戻す。
   * Windows は cwd（またはその下のフォルダー）を掴んでいるプロセスがあると rename が失敗する（EBUSY・EPERM）。
   * git は掴まれたまま呼ぶと中身と登録を消してから落ちるので、消せないことを先に確かめる。
   * 戻せなければ busy + moved（一時名はフォルダー名から決まるので、次の機会に restoreProbe が戻す）
   */
  async function probeMovable(dir) {
    const tmp = probeName(dir);
    try { await io.rename(dir, tmp); }
    catch (e) {
      if (e?.code === 'ENOENT') return { ok: true };
      return { ok: false, busy: true, error: `probe: ${e?.code ?? e}` };
    }
    let last = null;
    for (let i = 0; i < 10; i++) {
      try { await io.rename(tmp, dir); return { ok: true }; }
      catch (e) { last = e; await sleep(30); }
    }
    return { ok: false, busy: true, moved: true, error: `probe restore: ${last?.code ?? last}` };
  }

  /** probeMovable で残った一時名（新旧両方）を元に戻す（落ちた・戻せなかった次の機会）。戻せなければ busy。残っていなければ ok */
  async function restoreProbe(entry) {
    const candidates = [probeName(entry.path), `${trimEnd(entry.path)}.ply-removing`];
    if (await exists(entry.path)) { for (const tmp of candidates) await io.rmdir(tmp).catch(() => {}); return { ok: true }; }
    for (const tmp of candidates) {
      if (!await exists(tmp)) continue;
      try { await io.rename(tmp, entry.path); return { ok: true }; }
      catch (e) { return { ok: false, busy: true, error: `probe restore: ${e?.code ?? e}` }; }
    }
    return { ok: true };
  }

  /** ブランチの取り込み先として確かめるコミット（ベースのブランチの先頭 → ルートの HEAD → ベース。消えたものの台帳・ブランチを片付けるときに使う） */
  async function containerFor(entry) {
    return (entry.baseBranch ? await wt.branchTip(entry.root, entry.baseBranch) : null) ?? (await git.headCommit(entry.root)) ?? entry.base ?? null;
  }

  /** 作業のメモの置き場（<id>.tmp）を消す。中のリンクを外せなければ消さない（リンクの先まで消えうる） */
  async function removeTmp(entry) {
    const dir = tmpDirOf(entry);
    if (!owned(entry) || !await exists(dir)) return true;
    const links = await unlinkAll(dir, { io });
    if (!links.ok) { await writeLog({ ev: 'tmp-left', id: entry.id, error: links.error }); return false; }
    await io.rm(dir, { recursive: true, force: true }).catch(() => {});
    return !await exists(dir);
  }

  /**
   * 作業場所を作った場所（root。入れ子なら別の worktree）が消えていたら、同じリポジトリの本体（repoDir）から git を呼ぶ（Issue #728）。
   * 本体も無ければ false（ドライブが外れているなどで、触らない）
   */
  async function ensureRoot(entry) {
    if (await exists(entry.root)) return true;
    if (!entry.repoDir || sameDir(entry.root, entry.repoDir) || !await exists(entry.repoDir)) return false;
    const from = entry.root;
    await mutate((all) => { if (all[entry.id]) all[entry.id].root = entry.repoDir; });
    entry.root = entry.repoDir;
    await writeLog({ ev: 'root-fallback', id: entry.id, from, to: entry.repoDir });
    return true;
  }

  /**
   * 登録が外れた後の続き: リンクを外し、残りを消し、ブランチと台帳を片付ける（登録だけ外れた形を最後まで片付ける）。
   * フォルダーが残ったら（また掴まれた）台帳に leftover の印を付け、次の settle・sweep で消し直す
   */
  async function cleanupLeftovers(entry, container) {
    const links = await unlinkAll(entry.path, { io });
    if (!links.ok) {
      // リンクが残る再帰削除は、Windows のジャンクションの先まで消えうる。ブランチ・台帳も動かさず止める
      await setState(entry.id, 'ready', { leftover: 'folder', removeWhy: 'links', lastError: String(links.error).slice(0, 300), ...failedMark(entry) });
      await writeLog({ ev: 'remove-failed', id: entry.id, why: 'links', error: links.error });
      return { action: 'failed', why: 'links', error: links.error };
    }
    await io.rm(entry.path, { recursive: true, force: true }).catch(() => {});
    if (await exists(entry.path)) {
      await finishRemoval(entry, container, { keepEntry: true });
      await setState(entry.id, 'ready', { leftover: 'folder', ...failedMark(entry) });
      await writeLog({ ev: 'leftover', id: entry.id });
      return { action: 'kept', why: 'leftover' };
    }
    return finishRemoval(entry, container);
  }

  // ---------------------------------------------------------------- 作る

  /**
   * cwd の Git ルートから、今の HEAD で worktree を作る。失敗は { ok: false, reason }（reason: not-git / no-commits / git / disabled）。
   * purpose: 'conversation'（人が分けた会話）か 'task'（委譲の子）。sessionId は使う会話、parentSessionId は取り込みを頼む相手（子なら依頼元）。
   * nested: worktree の中からも作る（worktree の中で動く依頼元が子を分けるとき）
   */
  async function create({ cwd, sessionId = null, parentSessionId = null, taskId = null, purpose = 'conversation', nested = false, from = null, sendId = null }) {
    if (disabled) return { ok: false, reason: 'disabled' };
    const info = await git.repoInfo(cwd);
    if (!info) return { ok: false, reason: 'not-git' };
    await load();
    if (sendId) {
      const existing = Object.values(entries).find(e => e.sessionId === sessionId && e.sendId === sendId && e.state === 'ready');
      if (existing) return { ok: true, entry: { ...existing } };
    }
    if (!nested && Object.values(entries).some((e) => insideDir(info.root, e.path))) return { ok: false, reason: 'already-split' };
    const head = from?.startPoint ?? await git.headCommit(info.root);
    if (!head) return { ok: false, reason: 'no-commits' };
    const status = await git.readGit(info.root, ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=no']);
    const parsed = status.ok ? git.parseStatus(status.stdout) : null;
    const repoDir = path.basename(info.commonDir) === '.git' ? path.dirname(info.commonDir) : info.root;
    const parent = `${path.dirname(slash(repoDir))}/${path.basename(slash(repoDir))}.pleiad`;
    // Git が返すルートは実体のパスなので、cwd が 8.3 の短い名前（RUNNER~1 など）だとルートの外に見える。
    // そのときだけ実体のパスで比べ直す（origin は利用者が開いた形のまま残す）
    const subOf = (p) => trimEnd(path.relative(info.root, p) ?? '');
    const within = (s) => !s.startsWith('..') && !path.isAbsolute(s);
    let sub = subOf(cwd);
    if (!within(sub)) {
      const real = await io.realpath(cwd).catch(() => null);
      if (real) sub = subOf(real);
    }
    let id = null;
    for (let i = 0; i < 30 && !id; i++) {
      const pick = `pleiad-${crypto.randomBytes(2).toString('hex')}`;
      if (entries[pick] || await exists(`${parent}/${pick}`) || await wt.branchTip(info.root, `pleiad/${pick}`)) continue;
      id = pick;
    }
    if (!id) return { ok: false, reason: 'git', error: 'no free id' };
    const entry = { id, state: 'creating', purpose, repoDir: slash(repoDir), root: info.root, origin: slash(cwd), sub: within(sub) ? sub : '',
      path: `${parent}/${id}`, branch: `pleiad/${id}`, base: from?.base ?? head, baseBranch: from ? from.baseBranch ?? null : parsed?.branch ?? null,
      sessionId, parentSessionId, taskId, ...(sendId ? { sendId } : {}), createdAt: now(), kept: false };
    busyIds.add(id);
    try {
      await mutate((all) => { all[id] = entry; });
      try { await io.mkdir(parent, { recursive: true }); } catch (e) { await rollbackCreating(entry); return { ok: false, reason: 'git', error: String(e?.message ?? e) }; }
      const added = await wt.worktreeAdd(info.root, { path: entry.path, branch: entry.branch, startPoint: head });
      if (!added.ok) { await rollbackCreating(entry); return { ok: false, reason: 'git', error: added.error }; }
      // 作ったときのベースのブランチの upstream（統合先）。後でベースのブランチが消えても・upstream を付け替えても、取り込み先として見る
      const remotes = entry.baseBranch ? await wt.remoteRefs(info.root, entry.baseBranch) : null;
      await io.mkdir(tmpDirOf(entry), { recursive: true }).catch(() => {});
      await mutate(() => { entry.state = 'ready'; if (remotes?.upstream) entry.upstream = remotes.upstream; });
      log(`worktree created ${id}`);
      return { ok: true, entry: { ...entry } };
    } catch (e) {
      await rollbackCreating(entry).catch(() => {});
      return { ok: false, reason: 'git', error: String(e?.message ?? e) };
    } finally { busyIds.delete(id); }
  }

  /** 作成の途中で落ちた・失敗したものを、何も残さず戻す（フォルダー・登録・ブランチ・台帳）。リンクを外せなければ消さず、理由を台帳に残す */
  async function rollbackCreating(entry) {
    if (owned(entry)) {
      if (await exists(entry.path)) {
        const links = await unlinkAll(entry.path, { io });
        if (!links.ok) {
          await setState(entry.id, 'ready', { removeWhy: 'links', lastError: String(links.error).slice(0, 300), ...failedMark(entry) });
          await writeLog({ ev: 'remove-failed', id: entry.id, why: 'links', error: links.error, during: 'create-rollback' });
          return { ok: false, why: 'links', error: links.error };
        }
      }
      const removed = await wt.worktreeRemove(entry.root, entry.path);
      if (!removed.ok && await exists(entry.path)) await io.rm(entry.path, { recursive: true, force: true }).catch(() => {});
      await wt.worktreePrune(entry.root);
      const tip = await wt.branchTip(entry.root, entry.branch);
      if (tip === entry.base && !await wt.branchDelete(entry.root, entry.branch)) await wt.branchDeleteContained(entry.root, entry.branch, tip, tip);
      await removeTmp(entry);
    }
    await mutate((all) => { delete all[entry.id]; });
    await io.rmdir(path.dirname(entry.path)).catch(() => {});
    return { ok: true };
  }

  // ---------------------------------------------------------------- 状態

  /**
   * Git を起こさずに、先端と取り込み先を変えうるファイルの更新を調べる。通常の files 形式だけを扱う。
   * 戻り: { key（変わったら点検し直す印）, tip（作業場所の HEAD が指すブランチの完全な名前か、切り離しならコミット。読めなければ null） } か null（印が取れない形）。
   * 作業場所の index は印に入れない: 「未取り込みの印」が見るのはコミットと参照だけで（未取り込みのコミットがあれば、作業ファイルの変更は消す判断に関わらない）、
   * index は作業中のエージェントが git add・git status のたびに書き換えるので、入れると印が毎回外れて点検が省けない
   */
  async function retainedStamp(entry) {
    if (typeof entry.repoDir !== 'string' || !entry.repoDir) return null;
    if (process.env.GIT_DIR || process.env.GIT_COMMON_DIR || process.env.GIT_NAMESPACE || process.env.GIT_WORK_TREE) return null;
    const common = path.resolve(entry.repoDir, '.git');
    async function gitDir(cwd) {
      const marker = path.join(cwd, '.git');
      if ((await io.stat(marker)).isDirectory()) return marker;
      const match = /^gitdir: (.+)$/.exec((await io.readFile(marker, 'utf8')).trim());
      if (!match) throw new Error('gitdir');
      const dir = path.resolve(cwd, match[1]);
      const shared = path.resolve(dir, (await io.readFile(path.join(dir, 'commondir'), 'utf8')).trim());
      if (!sameDir(shared, common)) throw new Error('commondir');
      return dir;
    }
    const optional = work => work.catch(e => { if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return null; throw e; });
    const stat = file => optional(io.stat(file, { bigint: true }));
    try {
      const [child, root, reftable] = await Promise.all([gitDir(entry.path), gitDir(entry.root), stat(path.join(common, 'reftable'))]);
      if (reftable || !insideDir(child, path.join(common, 'worktrees'))) return null;
      const heads = await Promise.all([child, root].map(dir => io.readFile(path.join(dir, 'HEAD'), 'utf8')));
      const refs = new Set([...heads.map(head => /^ref: (.+)$/.exec(head.trim())?.[1]), entry.baseBranch && `refs/heads/${entry.baseBranch}`].filter(Boolean));
      const refFiles = [...refs];
      if (refFiles.some(ref => !ref.startsWith('refs/heads/') || ref.includes('..') || ref.includes('\\'))) return null;
      // リモートの取り込み先（<remote>/<ベースのブランチ>・作ったときの upstream）と fetch の印。取り込み先がリモートで進んだら印が外れる
      const remoteNames = (await optional(io.readdir(path.join(common, 'refs/remotes')))) ?? [];
      const remoteFiles = [...remoteNames.flatMap(name => [path.join(common, 'refs/remotes', name),
        ...(entry.baseBranch && !entry.baseBranch.includes('..') ? [path.join(common, 'refs/remotes', name, entry.baseBranch)] : [])]),
        ...(typeof entry.upstream === 'string' && entry.upstream.startsWith('refs/remotes/') && !entry.upstream.includes('..') ? [path.join(common, entry.upstream)] : [])];
      const files = [...[child, root].map(dir => path.join(dir, 'config.worktree')),
        ...['packed-refs', 'config', 'shallow', 'info/grafts', 'FETCH_HEAD'].map(file => path.join(common, file)), path.join(common, 'refs/remotes'), ...remoteFiles];
      const [tips, fileStats, replacements] = await Promise.all([
        Promise.all(refFiles.map(ref => optional(io.readFile(path.join(common, ref), 'utf8')))),
        Promise.all(files.map(stat)), optional(io.readdir(path.join(common, 'refs/replace'))),
      ]);
      // 別の参照に転送するブランチや置換コミットは、ここで追う範囲から外す。
      if (tips.some(tip => tip && !/^[0-9a-f]{40}(?:[0-9a-f]{24})?\s*$/.test(tip)) || replacements?.length) return null;
      const fileStamps = fileStats.map(s => s ? `${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}` : '-');
      const head = heads[0].trim();
      const tip = /^ref: (refs\/heads\/.+)$/.exec(head)?.[1] ?? (/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(head) ? head : null);
      // tip のコミット（ブランチの loose ref か、切り離しの hash）。packed-refs の中なら null（ここでは読まない）
      const tipCommit = (tip?.startsWith('refs/heads/') ? tips[refFiles.indexOf(tip)] : tip)?.trim() ?? null;
      const rootHeadText = heads[1].trim();
      // リモートを追う ref が 1 つでもあるか（無ければ lean でリモートの cherry・PR の確かめに git を起こさない）。packed-refs は loose が無いときだけ読む
      const hasRemotes = remoteNames.length > 0
        || Boolean((await optional(io.readFile(path.join(common, 'packed-refs'), 'utf8')))?.includes(' refs/remotes/'));
      return { key: JSON.stringify([child, root, ...heads, ...tips, ...fileStamps]), tip, commit: tipCommit && /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(tipCommit) ? tipCommit : null,
        rootHead: /^ref: (refs\/heads\/.+)$/.exec(rootHeadText)?.[1] ?? rootHeadText, hasRemotes };
    } catch { return null; }
  }

  /** 未取り込みの確かめに使う、取り込み先のコミット・ブランチ（ベースのコミット・ベースのブランチの先頭・ルートの今の HEAD） */
  const mergeSources = (entry) => [entry.base, entry.baseBranch ? `refs/heads/${entry.baseBranch}` : null, 'HEAD'].filter(Boolean);
  /** cherry で照合する取り込み先の名前。HEAD がベースのブランチに居ることが分かっていれば重複させない */
  const mergeTargetRefs = (entry, rootHead = null) => {
    const baseRef = entry.baseBranch ? `refs/heads/${entry.baseBranch}` : null;
    return [baseRef, ...(rootHead !== baseRef ? ['HEAD'] : [])].filter(Boolean);
  };
  /** cherry で照合する取り込み先のコミット（ベースのブランチの先頭・ルートの HEAD。重複は除く） */
  async function mergeTargets(entry, run = (checks) => Promise.all(checks.map(check => check()))) {
    const [baseTip, rootHead] = await run([() => entry.baseBranch ? wt.branchTip(entry.root, entry.baseBranch) : null, () => git.headCommit(entry.root)]);
    return [...new Set([baseTip, rootHead].filter(Boolean))];
  }
  /** lean の cherry で照合するリモートの取り込み先の名前（git を起こさずに決まる分だけ。無い名前は cherry が失敗して「取り込み済みでない」になる） */
  const remoteTargetRefs = (entry) => [...new Set([typeof entry.upstream === 'string' ? entry.upstream : null,
    entry.baseBranch ? `refs/remotes/origin/${entry.baseBranch}` : null].filter((ref) => ref && wt.isSafeRev(ref)))];

  /**
   * リモートの取り込み先（Issue #728）: <どのリモートでも>/<ベースのブランチ>・ベースのブランチの今の upstream・作ったときの upstream のうち、今あるもの。
   * 人がリモートで取り込んで、手元のベースのブランチを進めていない（pull していない）形を拾う。{ refs, oids }。読めなければ null
   */
  async function remoteTargets(entry) {
    const r = await wt.remoteRefs(entry.root, entry.baseBranch);
    if (!r) return null;
    const want = new Set([entry.upstream, r.upstream].filter(Boolean));
    const branchOf = (ref) => ref.slice('refs/remotes/'.length).split('/').slice(1).join('/');
    const hits = r.remotes.filter((x) => want.has(x.ref) || (entry.baseBranch && branchOf(x.ref) === entry.baseBranch));
    return { refs: hits.map((x) => x.ref), oids: [...new Set(hits.map((x) => x.oid))] };
  }

  /**
   * tip を厳密に含む（tip より先に進んだ）リモートの統合ブランチ（origin/integrate・origin/develop など）。そこへ取り込まれていれば、コミットはリモートに残る。
   * 次は数えない: Pleiad の作業ブランチ（<remote>/pleiad/…。ほかの子の作業）・先頭が tip と同じもの（開いたままの PR のブランチ。取り込みではない）
   */
  async function integrationContainers(entry, tip) {
    const inside = await wt.remotesContaining(entry.root, tip);
    return (inside ?? []).filter((x) => x.oid !== tip && !/^refs\/remotes\/[^/]+\/pleiad\//.test(x.ref)).map((x) => x.oid);
  }

  /**
   * squash・rebase で取り込まれた PR の確かめ。答えは台帳（prCheck）に覚える: 取り込み済みは同じ先頭のあいだずっと、取り込まれていないは prRecheckMs のあいだ。
   * mode: 'cache'（覚えた答えだけ。右パネル）/ 'lookup'（人が頼んだ片付け）/ 関数（自動の片付け。gh を起こす前に呼び、false なら覚えた答えだけ）。
   * 戻り: 覚えた・確かめた答え（{ tip, merged, number?, at }）か null（分からない = 取り込み済みと見ない）
   */
  async function prCheck(entry, tip, mode = 'cache') {
    if (!HASH_RE.test(String(tip ?? ''))) return null;
    const cached = entry.prCheck?.tip === tip ? entry.prCheck : null;
    if (cached?.merged || (cached && now() - cached.at < prRecheckMs) || mode === 'cache') return cached;
    // リモートの無いリポジトリ（試験の一時のリポジトリ・手元だけのもの）では gh を起こさない（リモートを追う ref が 1 つも無ければ無いと見る）
    const remotes = await git.readGit(entry.root, ['for-each-ref', '--count=1', '--format=%(refname)', 'refs/remotes']);
    if (!remotes.ok || !remotes.stdout.trim()) return cached;
    if (typeof mode === 'function' && !mode()) return cached;
    const r = await prLookup({ root: entry.root, tip, entry }).catch(() => null);
    if (!r) { await writeLog({ ev: 'pr-unknown', id: entry.id, tip }); return cached; }
    const rec = { tip, merged: r.merged === true, ...(r.number ? { number: r.number } : {}), at: now() };
    await mutate((all) => { if (all[entry.id]) all[entry.id].prCheck = rec; });
    entry.prCheck = rec;
    return rec;
  }

  /**
   * 状態。{ exists, ok, dirty（未コミット・未追跡のファイル数）, ahead（ベースからの新しいコミット）, merged, tip, files（ベースとの差のファイル数。files: true のとき）, at }
   * ok: false は分からない（git が応答しない・壊れている）
   *
   * 起こす git は、取り込み済みの判定まで status 1・rev-list 1〜2 本（以前は 6〜9 本）。判定は同じ:
   *   - tip（作業場所の HEAD のコミット）は status --branch の oid（rev-parse HEAD と同じコミット）。作業場所のルートは台帳の場所なので、ルートを調べる rev-parse も省く
   *   - ahead = ベースから tip までのコミット数（0 なら tip はベースの祖先 = 取り込み済み・変更なし）
   *   - ahead > 0 のときの merged は、tip がベース・ベースのブランチの先頭・ルートの HEAD のどれかの祖先か。`rev-list --count tip --not <3 つ>` が 0 ⇔ どれかの祖先
   *     （isAncestor を 1 つずつ呼んで一つでも true、と同じ）。0 より大きければ、3 つとも解決できたうえで全部の祖先でない = unmergedVerified。
   *     名前が解決できない（ブランチが消えた・ルートの HEAD が空など）ときは git が失敗するので、これまでどおり 1 つずつ確かめる
   */
  async function inspect(entry, { files = false, auto = false, pr = 'cache' } = {}) {
    if (!await exists(entry.path)) return { exists: false, ok: true, dirty: 0, ahead: 0, merged: false, tip: null };
    // 自動の片付けでは、主スレッドを止める Git の起動を連続させない。右パネルの点検は並列のまま。
    const run = async (checks) => {
      if (!auto) return Promise.all(checks.map(check => check()));
      const results = [];
      for (const check of checks) results.push(await check());
      return results;
    };
    const status = await git.readStatus(entry.path, { direct: true });
    const tip = status?.oid ?? null;
    if (!status || !tip) return { exists: true, ok: false };
    const ahead = await wt.countCommits(entry.root, entry.base, tip);
    if (ahead == null) return { exists: true, ok: false };
    let merged = ahead === 0;
    let via = merged ? 'base' : null;
    let containers = [];
    let unmergedVerified = false;
    let patch = null;
    let prMerged = null;
    let targets = [];
    if (!merged) {
      // 取り込み先: 手元（ベース・ベースのブランチ・ルートの HEAD）とリモート（<remote>/<ベースのブランチ>・upstream）
      const remote = await remoteTargets(entry);
      const unreached = await wt.countUnreachable(entry.root, tip, [...mergeSources(entry), ...(remote?.refs ?? [])]);
      if (unreached != null) {
        merged = unreached === 0;
        if (merged) { via = 'ancestor'; containers = remote?.oids ?? []; }
      } else {
        targets = [...new Set([...await mergeTargets(entry, run), ...(remote?.oids ?? [])])];
        const ancestors = await run(targets.map(target => () => wt.isAncestor(entry.root, tip, target)));
        merged = ancestors.some(r => r === true);
        if (merged) { via = 'ancestor'; containers = targets.filter((_, i) => ancestors[i] === true); }
      }
      if (!merged) {
        // リモートの統合ブランチ（origin/integrate など）へ取り込まれた
        const inside = await integrationContainers(entry, tip);
        if (inside.length) { merged = true; via = 'remote'; containers = inside; }
      }
      if (!merged) {
        // チェリーピック・リベースでコミットが作り直された取り込み。ベースが取り込み先から辿れなくても、
        // ベース以降のすべてのコミットが upstream に同じパッチであれば取り込み済み。`+` が 1 つでもあれば残す
        if (!targets.length) targets = [...new Set([...await mergeTargets(entry, run), ...(remote?.oids ?? [])])];
        let allRejected = targets.length > 0;
        for (const target of targets) {
          const cherry = await wt.cherryMerged(entry.root, tip, entry.base, target);
          if (cherry?.merged) {
            merged = true;
            via = 'cherry';
            patch = { tip, base: entry.base, upstream: target, at: now() };
            break;
          }
          if (!cherry) allRejected = false;
        }
        if (!merged && allRejected) unmergedVerified = true;
      }
      if (!merged) {
        // squash で取り込まれた PR（先頭が今の tip と同じ PR が取り込み済み）。gh が無い・分からないときは取り込み済みと見ない
        const checked = await prCheck(entry, tip, pr);
        if (checked?.merged) { merged = true; via = 'pr'; prMerged = checked; }
      }
    }
    const out = { exists: true, ok: true, dirty: status.dirty, ahead, merged, tip, branch: status.branch, at: entry.createdAt, ...(patch ? { patch } : {}),
      ...(via ? { via } : {}), ...(containers.length ? { containers } : {}), ...(prMerged ? { prMerged } : {}) };
    // 無視された生成物は status に出ない。消してよい状態のときだけ調べ、temporary/ のメモや検証の出力があるものは消さない
    if (out.dirty === 0 && merged) {
      const ignored = await wt.ignoredFiles(entry.path);
      if (ignored == null) out.artifactsUnknown = true;
      else {
        const artifacts = blockedIgnoredFiles(ignored);
        if (artifacts.length) out.artifacts = artifacts.slice(0, 30);
        out.artifactCount = artifacts.length;
      }
    }
    if (auto) out.unmergedVerified = unmergedVerified && !merged;
    // 未追跡を数えない形に落ちた status（時間切れのあとの --untracked-files=no）。dirty は未追跡を含まないので、消す根拠にしない（classify が unknown にする）
    if (status.degraded) out.degraded = true;
    if (!(out.dirty === 0 && merged)) {
      const [last, tree] = await run([() => ahead > 0 ? git.readGit(entry.root, ['log', '-1', '--format=%ct', tip]) : null,
        () => files ? git.snapshotTree(entry.path) : null]);
      if (last) {
        const ms = Number(last.stdout.trim()) * 1000;
        if (last.ok && Number.isFinite(ms)) out.at = Math.max(out.at, ms);
      }
      if (files) {
        const diff = tree ? await git.diffFiles(entry.root, entry.base, tree) : null;
        out.files = diff ? diff.total.files : status.dirty;
        out.fileList = diff ? diff.files.slice(0, 30).map((f) => f.path) : [];
      }
    }
    return out;
  }

  /** 'empty'（変更なし）/ 'merged'（取り込み済み）/ 'unmerged'（残す）/ 'artifacts'（生成物あり）/ 'unknown'（分からない）/ 'missing'（フォルダーが無い） */
  function classify(info) {
    if (!info.exists) return 'missing';
    if (!info.ok) return 'unknown';
    if (info.degraded) return 'unknown';   // 未追跡の数が入っていない status は、変更なし・取り込み済みと読んで消さない（git が消すのを断る安全だけに頼らない）
    if (info.artifactsUnknown) return 'unknown';
    if (info.dirty === 0 && info.ahead === 0) return info.artifactCount ? 'artifacts' : 'empty';
    if (info.dirty === 0 && info.merged) return info.artifactCount ? 'artifacts' : 'merged';
    return 'unmerged';
  }

  // ---------------------------------------------------------------- 消す

  /** 消す前の最後の確かめ。使っているもの（走っているターン・シェル・委譲の子）があれば止める。releasing 以外の会話が居ても止める */
  async function guard(entry, releasing, snapshot) {
    const u = await users(entry, snapshot).catch(() => null);
    if (!u) return 'unknown';
    if (u.busy.length) return 'busy';
    if (u.attached.some((a) => !releasing.includes(a.sessionId))) return 'attached';
    return null;
  }

  const setState = (id, state, extra = {}) => mutate((all) => { if (all[id]) Object.assign(all[id], { state }, extra); });
  /** 消すのに失敗した印（台帳に残るので再起動の後も効く）。retryAt が null なら自動の片付けではもう試さない */
  const failedMark = (entry) => {
    const n = (entry.removeFailures ?? 0) + 1;
    return { removeFailures: n, retryAt: n <= backoffMs.length ? now() + backoffMs[n - 1] : null };
  };
  /** 自動の片付けで試してよいか（消すのに失敗していない・待ちが明けた） */
  const due = (entry) => !(entry.removeFailures > 0) || (entry.retryAt != null && now() >= entry.retryAt);

  /** worktree remove をやり直し付きで。busy（掴まれている）は数回待つ */
  async function removeWithRetry(entry, doRemove) {
    let last = null;
    for (let attempt = 0; ; attempt++) {
      last = await doRemove(entry.root, entry.path);
      if (last.ok || !last.busy || attempt >= retryMs.length) return last;
      await sleep(retryMs[attempt]);
    }
  }

  /** 消した後の片付け: 登録の掃除・ブランチ・台帳・空になった置き場。keepEntry はフォルダーが残ったとき（台帳に leftover の印を付けて消し直す分） */
  async function finishRemoval(entry, container = null, { keepEntry = false } = {}) {
    await wt.worktreePrune(entry.root);
    const tip = await wt.branchTip(entry.root, entry.branch);
    let branchLeft = false;
    if (tip) {
      // container は 1 つか複数（リモートの取り込み先・統合ブランチ）。どれかから辿れれば名前を外す
      const list = [...new Set((Array.isArray(container) ? container : [container]).filter(Boolean))];
      let ok = await wt.branchDelete(entry.root, entry.branch);
      for (const c of list) { if (ok) break; ok = await wt.branchDeleteContained(entry.root, entry.branch, tip, c); }
      if (!ok && entry.prCheck?.merged && entry.prCheck.tip === tip) {
        // squash で取り込まれた PR の先頭と、今のブランチの先頭が同じ。先頭が同じときだけ参照を外す（コミットは PR の先頭としてリモートに残る）
        await writeLog({ ev: 'branch-unref', id: entry.id, branch: entry.branch, tip, pr: entry.prCheck.number ?? null, method: 'pr' });
        ok = await wt.branchDeleteRef(entry.root, entry.branch, tip);
      }
      if (!ok && entry.patch?.tip === tip && entry.patch?.base === entry.base && entry.patch?.upstream) {
        // リベース・チェリーピックで取り込まれたブランチは、branch -d も祖先判定も通らない。
        // 台帳に残した cherry の先頭と今の先頭が同じで、今も同じパッチが取り込み先にあるときだけ参照を外す
        const still = await wt.cherryMerged(entry.root, tip, entry.base, entry.patch.upstream);
        if (still?.merged) {
          await mutate((all) => { if (all[entry.id]) all[entry.id].branchRemoval = { tip, upstream: entry.patch.upstream, method: 'cherry', at: now() }; });
          await writeLog({ ev: 'branch-unref', id: entry.id, branch: entry.branch, tip, upstream: entry.patch.upstream, method: 'cherry' });
          ok = await wt.branchDeleteRef(entry.root, entry.branch, tip);
        }
      }
      branchLeft = !ok;
      if (branchLeft) await writeLog({ ev: 'branch-left', id: entry.id, branch: entry.branch, tip, container });
    }
    retained.delete(entry.id);
    if (!keepEntry) {
      await removeTmp(entry);
      await mutate((all) => { delete all[entry.id]; });
    }
    await io.rmdir(path.dirname(entry.path)).catch(() => {});
    log(`worktree removed ${entry.id}`);
    return { action: 'removed', branchLeft };
  }

  /**
   * 消す。kind は classify の結果（'empty' | 'merged'）。archive は退避の撮影の結果（退避して消すとき）。
   * 戻り: { action: 'removed' | 'kept' | 'failed', why? }。失敗したら台帳は ready に戻し、フォルダーはそのまま
   */
  async function removeEntry(entry, { kind, release: releasing = [], archived = null, snapshot, containers = [] }) {
    if (!owned(entry)) return { action: 'kept', why: 'unowned' };
    const attempts = [];
    const revert = async (why, error) => {
      await setState(entry.id, 'ready', { removeWhy: why, ...(error ? { lastError: String(error).slice(0, 300) } : {}), ...(attempts.length ? { removeAttempts: attempts.slice(-ATTEMPTS_KEEP) } : {}), ...failedMark(entry) });
      if (error || attempts.length) await writeLog({ ev: 'remove-failed', id: entry.id, why, error: error ?? null, attempts });
      return { action: 'failed', why, ...(error ? { error } : {}) };
    };
    await setState(entry.id, 'removing');
    const g = await guard(entry, releasing, snapshot);
    if (g) { await setState(entry.id, 'ready'); return { action: 'kept', why: g }; }
    // 前の回の rename の確かめで残った一時名を先に戻す（戻せなければまだ掴まれている）
    const restored = await restoreProbe(entry);
    if (!restored.ok) { await setState(entry.id, 'ready'); return { action: 'kept', why: 'busy' }; }
    if (!await unchanged(entry, archived)) return revert('changed');
    const links = await unlinkAll(entry.path, { io });
    if (!links.ok) return revert('links', links.error);
    if (releasing.length) await release(entry, releasing).catch(() => {});
    // 消す直前に、その中を cwd に持つもの（warm に残った MCP・保持役の子・Pleiad が起こした子と子孫）を畳む。畳めなくても消すのを止めない（probe が掴まれたことを見る）
    await unhold(entry).catch(() => {});
    const doRemove = async (root, dir) => {
      // git は掴まれたまま呼ぶと中身と登録を消してから落ちる（Windows）。先に rename で消せるか確かめ、掴まれていれば git を呼ばない
      const again = await restoreProbe(entry);
      if (!again.ok) { attempts.push(again.error); return { ok: false, busy: true, error: again.error }; }
      const probe = await probeMovable(dir);
      if (!probe.ok) { attempts.push(probe.error); return { ok: false, busy: true, error: probe.error }; }
      const r = await (archived ? removeForced : remove)(root, dir);
      if (!r.ok) attempts.push(String(r.error ?? '').slice(0, 300));
      return r;
    };
    const removed = await removeWithRetry(entry, doRemove);
    let container = archived?.commit ?? null;
    if (!container && kind === 'merged') container = [await containerFor(entry), ...containers];
    if (!container && kind === 'empty') container = entry.base;
    if (removed.ok) return finishRemoval(entry, container);
    // git が中身と登録を消してから落ちた形を拾う: 登録が外れ、直下の .git も無い（git は消しにかかるとき先に .git を消す）なら、
    // 失敗にせず残りを自分で消しきる。.git が残るなら登録だけ失われた無傷の作業場所かもしれないので触らない
    const list = await wt.worktreeList(entry.root);
    if (!list || list.some((w) => sameDir(w.path, entry.path)) || await hasGitDir(entry.path)) return revert(removed.busy ? 'busy' : 'git', removed.error);
    await writeLog({ ev: 'half-removed', id: entry.id, error: removed.error ?? null, attempts });
    return cleanupLeftovers(entry, container);
  }

  /**
   * 片付け。状態を見て、変更なし・取り込み済みなら消し、未取り込み・分からない・使っているものがあれば残す。
   * release: 消してよい会話（その cwd を元の場所へ戻してから消す。委譲の子が終わったとき・人が元の場所へ戻したとき）
   * auto: 自動の片付け（sweep）から。消すのに失敗した後の待ち（REMOVE_BACKOFF_MS）の間は試さない（why: 'backoff'）
   * 戻り: { action: 'removed' | 'kept' | 'failed' | 'skip', kind?, why?, info? }
   */
  async function settle(id, opts = {}) {
    const result = await settleOnce(id, opts);
    await noteKept(id, result);
    return result;
  }

  /**
   * 残した理由（Issue #728）。kept の why（busy・attached・kept・leftover・unowned・root-missing など）か、点検の結果
   * （dirty: 未コミット・未追跡のファイル / unmerged: どこにも取り込まれていないコミット / artifacts / unknown）
   */
  const keptWhy = (r) => r?.action === 'kept' || r?.action === 'failed' || (r?.action === 'skip' && r.why)
    ? (r.why ?? (r.kind === 'unmerged' && r.info?.dirty > 0 ? 'dirty' : r.kind) ?? 'unknown') : null;

  /** 残した理由が前の回と変わったときだけ、台帳（keptWhy）と worktrees.log に残す（毎回の片付けで記録を膨らませない） */
  async function noteKept(id, result) {
    const why = keptWhy(result);
    const entry = entries?.[id];
    if (!why || !entry || entry.keptWhy === why) return;
    // 点検を省いた残し（前の回と同じ・1 本の rev-list）は未コミットのファイルを見ていない。前に dirty と分かっていれば書き換えない
    if (result.lean && entry.keptWhy === 'dirty') return;
    await mutate((all) => { if (all[id]) all[id].keptWhy = why; });
    await writeLog({ ev: 'kept', id, why, ...(result.action === 'failed' ? { failed: true } : {}) });
  }

  async function settleOnce(id, { release: releasing = [], auto = false, snapshot, prLookups = auto ? 'cache' : 'lookup' } = {}) {
    await load();
    const entry = entries[id];
    if (!entry || entry.state !== 'ready' || busyIds.has(id)) return { action: 'skip' };
    // 「残す」の印は、自動の片付けでは消さない（sweep が先に外すが、settle を直接呼ばれても同じ。消すのは人が頼んだ片付けだけ）
    if (auto && entry.kept) return { action: 'kept', why: 'kept' };
    if (auto && !due(entry)) { stats.backoff++; return { action: 'skip', why: 'backoff' }; }
    busyIds.add(id);
    try {
      // 作った場所（入れ子なら親の worktree）が消えていれば本体から。本体も無ければ触らない
      if (!await ensureRoot(entry)) return { action: 'kept', why: 'root-missing' };
      // フォルダーだけ残ったもの（登録は外れている）を消し直す
      if (entry.leftover === 'folder') {
        if (entry.kept) return { action: 'kept', why: 'kept' };
        const g = await guard(entry, releasing, snapshot);
        if (g) return { action: 'kept', why: g };
        return cleanupLeftovers(entry, await containerFor(entry));
      }
      // 前の回の rename の確かめで残った一時名を先に戻す
      const restored = await restoreProbe(entry);
      if (!restored.ok) return { action: 'kept', why: 'busy' };
      const g = await guard(entry, releasing, snapshot);
      if (g) return { action: 'kept', why: g };
      const stamp = auto ? await retainedStamp(entry) : null;
      if (auto && !stamp) stats.noStamp++;
      // 1. 前の回から参照もファイルも動いていない（未取り込みと確かめた印のまま）→ git を起こさない。
      //    PR の取り込みは手元のファイルを動かさないので、印は prRecheckMs で古くして確かめ直す
      const held = retained.get(id);
      if (stamp && held?.key === stamp.key && now() - held.at < prRecheckMs) { stats.retainedHit++; return { action: 'kept', kind: 'unmerged', lean: true }; }
      retained.delete(id);
      const hold = (key) => retained.set(id, { key, at: now() });
      // 2. 動いた（取り込み先が進んだ・コミットが増えた）→ 1 本の rev-list で「どの取り込み先からも・どのリモートからも辿れないコミットがある」と確かめられれば、残す。
      //    残す判断だけに使う（消す・分からないは下の全部の点検へ進む）ので、古い・食い違う結果になっても消すのが遅れるだけで、消し過ぎない。
      //    tip がベースのコミットそのもの（変更なし・未コミットのファイルだけ）なら、辿れないコミットは無いので起こさない
      if (stamp?.tip && stamp.commit !== entry.base) {
        const unreached = await wt.countUnreachable(entry.root, stamp.tip, mergeSources(entry), { remotes: true });
        if (unreached != null && unreached > 0) {
          // 祖先ではなくても、チェリーピック・リベースで同じパッチが入っていることがある。
          // lean の残す判定でも cherry を確かめ、同じパッチなら下の全部の点検（削除）へ進める
          let patchMerged = false;
          for (const target of [...mergeTargetRefs(entry, stamp.rootHead), ...(stamp.hasRemotes ? remoteTargetRefs(entry) : [])]) {
            if ((await wt.cherryMerged(entry.root, stamp.tip, entry.base, target))?.merged) { patchMerged = true; break; }
          }
          if (!patchMerged && prLookups !== 'cache' && stamp.hasRemotes) {
            // squash で取り込まれた PR（下の全部の点検で、改めて確かめて消す）
            const hash = stamp.commit ?? (await git.readGit(entry.root, ['rev-parse', '--verify', '-q', stamp.tip])).stdout?.trim();
            if ((await prCheck(entry, hash, prLookups))?.merged) patchMerged = true;
          } else if (!patchMerged && stamp.commit && entry.prCheck?.merged && entry.prCheck.tip === stamp.commit) patchMerged = true;
          if (!patchMerged) {
            stats.leanKept++;
            if (stamp.key === (await retainedStamp(entry))?.key) hold(stamp.key);
            return { action: 'kept', kind: 'unmerged', lean: true };
          }
        }
      }
      if (auto) stats.inspected++;
      const info = await inspect(entry, { auto, pr: prLookups });
      let kind = classify(info);
      if (info.patch) await mutate((all) => { if (all[id]) all[id].patch = info.patch; });
      // 取り込み済み・変更なしで、無視されたファイルだけが残っているもの。止める理由にはしない（Issue: 取り込み済みの worktree が消えずディスクを埋めた）:
      // 空のフォルダーだけなら普通に消し、中身があれば（小さいものを）退避の隠し ref に含めてから消す。調べられない・撮れない・変わったときだけ残す（失敗の待ちが付く）
      if (kind === 'artifacts' && owned(entry)) {
        const plan = await planIgnored(entry.path);
        if (plan && !plan.extra.length && !plan.skipped.length) kind = info.ahead === 0 ? 'empty' : 'merged';
        else if (plan) {
          const archived = await archiveAndRemove(entry, plan, { releasing, snapshot });
          if (archived.action === 'removed') return { ...archived, kind: 'archived' };
          if (archived.action === 'failed' && entries[id]?.state === 'ready') await setState(id, 'ready', { removeWhy: archived.why, ...failedMark(entry) });
          await setState(id, 'ready', { holdReason: 'artifacts', artifactFiles: info.artifacts ?? [] });
          return { ...archived, kind };
        }
      }
      if (kind === 'artifacts') await setState(id, 'ready', { holdReason: 'artifacts', artifactFiles: info.artifacts ?? [] });
      else if (entry.holdReason === 'artifacts') await setState(id, 'ready', { holdReason: undefined, artifactFiles: undefined });
      // コミットが未取り込みなら、未ステージのファイルだけが変わっても削除対象にはならない。
      // 作業ファイルの差分だけで残したものや、判定できなかったものは次も点検する。
      if (stamp && info.unmergedVerified && stamp.key === (await retainedStamp(entry))?.key) hold(stamp.key);
      if (kind === 'missing') {
        if (!owned(entry)) return { action: 'kept', why: 'unowned' };
        await finishRemoval(entry, await containerFor(entry)).catch(() => {});
        return { action: 'removed', kind };
      }
      if (kind === 'unknown' && owned(entry)) {
        // git が中身と登録を消してから落ちた形（半分消えた）なら、続きを自分で消しきる。
        // 直下に .git が残るものは登録だけ失われた無傷の作業場所かもしれない（元のリポジトリの clone し直しなど）ので残す
        const list = await wt.worktreeList(entry.root);
        if (list && !list.some((w) => sameDir(w.path, entry.path)) && !await hasGitDir(entry.path)) return cleanupLeftovers(entry, await containerFor(entry));
      }
      if (kind !== 'empty' && kind !== 'merged') return { action: 'kept', kind, info };
      if (info.via && info.via !== 'base') await writeLog({ ev: 'merged', id, via: info.via, tip: info.tip, ...(info.prMerged?.number ? { pr: info.prMerged.number } : {}) });
      const result = await removeEntry(entry, { kind, release: releasing, snapshot, containers: info.containers ?? [] });
      return { ...result, kind };
    } finally { busyIds.delete(id); }
  }

  /**
   * 退避して消す。作業ツリー全体（未追跡と上限内の無視対象を含む）を隠し ref（refs/pleiad/archive/<id>/<時刻>）に撮り、
   * 撮り直した tree が同じことを確かめてから消す（撮影のあとに変わっていたら消さない）。使っているものがあれば消さない
   */
  async function archive(id, { release: releasing = [] } = {}) {
    await load();
    const entry = entries[id];
    if (!entry || entry.state !== 'ready' || busyIds.has(id)) return { action: 'skip' };
    if (!owned(entry)) return { action: 'kept', why: 'unowned' };
    busyIds.add(id);
    try {
      const g = await guard(entry, releasing);
      if (g) return { action: 'kept', why: g };
      if (!await exists(entry.path)) return { action: 'failed', why: 'missing' };
      const plan = await planIgnored(entry.path);
      if (!plan) return { action: 'kept', why: 'artifacts', artifacts: [] };
      return await archiveAndRemove(entry, plan, { releasing });
    } finally { busyIds.delete(id); }
  }

  /**
   * .gitignore で無視されているファイルのうち、作り直せると決まっていないもの（blockedIgnoredFiles）を、退避に含めるものと含めないものに分ける。
   * 空のフォルダーは失うものが無いので数えない。調べられなければ null（消さない）。ファイルは symlink を辿らず、1 つずつ相対パスで返す
   */
  async function planIgnored(dir) {
    const ignored = await wt.ignoredFiles(dir);
    if (ignored == null) return null;
    const extra = [];
    const skipped = [];
    let total = 0;
    let walked = 0;
    let overflow = 0;
    const take = (rel, size) => {
      if (size > IGNORED_FILE_MAX_BYTES || total + size > IGNORED_TOTAL_MAX_BYTES || extra.length >= IGNORED_FILES_MAX) { skipped.push(rel); return; }
      extra.push(rel); total += size;
    };
    const stack = blockedIgnoredFiles(ignored).map((p) => p.replace(/\/+$/, ''));
    while (stack.length) {
      const rel = stack.pop();
      if (walked >= IGNORED_WALK_MAX) { overflow++; continue; }
      const st = await io.lstat(path.join(dir, rel)).catch(() => null);
      if (!st) continue;
      if ((st.isDirectory() || st.isSymbolicLink()) && disposableIgnoredFile(rel + '/')) continue;
      walked++;
      if (st.isDirectory()) {
        let entries;
        try { entries = await io.readdir(path.join(dir, rel), { withFileTypes: true }); }
        catch (e) {
          // 種類が不明な項目を Node が lstat する間にログが消えると、同じ階層の一覧まで失う。次回に回す。
          if (e?.syscall === 'lstat' || e?.code === 'ENOENT') return null;
          skipped.push(`${rel}/`);
          continue;
        }
        for (const entry of entries) {
          const child = `${rel}/${entry.name}`;
          // Git の一覧と同じくフォルダーには / を付け、ログ名のフォルダーを中身ごと除外しない。
          if (entry.isFile() && disposableIgnoredFile(child)) continue;
          if ((entry.isDirectory() || entry.isSymbolicLink()) && disposableIgnoredFile(child + '/')) continue;
          stack.push(child);
        }
      } else take(rel, st.isSymbolicLink() ? 0 : st.size);
    }
    // 数え切れなかった分は名前を残せないので、含めなかったものとして印だけ付ける
    if (overflow) skipped.push(`(${overflow} more)`);
    return { extra, skipped };
  }

  // 退避後に作られた無視対象も含め、消す直前の内容と照合する。
  async function unchanged(entry, archived) {
    const plan = await planIgnored(entry.path);
    if (!plan) return false;
    if (!archived) return !plan.extra.length && !plan.skipped.length;
    const [again, tree] = await Promise.all([git.snapshotTree(entry.path, { extra: plan.extra }), wt.treeOf(entry.root, archived.commit)]);
    return !!again && again === tree;
  }

  /** 無視されたファイルも含めて退避してから消す */
  async function archiveAndRemove(entry, plan, { releasing = [], snapshot } = {}) {
    const shot = await wt.archiveWorktree(entry.path, entry.root, entry.id, archiveStamp(now()),
      { id: entry.id, base: entry.base, baseBranch: entry.baseBranch, origin: entry.origin, purpose: entry.purpose, sessionId: entry.sessionId, parentSessionId: entry.parentSessionId, taskId: entry.taskId },
      plan);
    if (!shot) return { action: 'failed', why: 'archive' };
    const result = await removeEntry(entry, { kind: 'archived', release: releasing, snapshot, archived: shot });
    return { ...result, ref: shot.ref };
  }

  // ---------------------------------------------------------------- 台帳と git の突き合わせ

  /**
   * 起動時の突き合わせ。作成中のまま残ったものは巻き戻し、片付けの途中で落ちたものは終わらせる（フォルダーが無ければ登録とブランチを外し、
   * あれば通常の状態に戻す）。フォルダーも登録も無いものは台帳から外す。リポジトリが読めない（ドライブが外れている）ものは触らない
   */
  async function reconcile() {
    await load();
    const report = { rolledBack: [], finished: [], dropped: [], restored: [], strays: [], failed: [] };
    for (const entry of Object.values(entries)) {
      // 1 つの失敗（壊れた台帳の項目・読めないフォルダー）で、ほかの突き合わせを止めない
      try { await reconcileOne(entry, report); }
      catch (e) { report.failed.push(entry.id); await writeLog({ ev: 'reconcile-failed', id: entry.id, error: String(e?.message ?? e).slice(0, 300) }); }
    }
    try { report.strays = (await discover()).map((s) => s.id); }
    catch (e) { await writeLog({ ev: 'reconcile-failed', id: null, error: String(e?.message ?? e).slice(0, 300) }); }
    return report;
  }

  async function reconcileOne(entry, report) {
    {
      if (!owned(entry)) return;
      // 作った場所（入れ子の親の worktree）が消えていれば本体から git を呼ぶ。本体も無ければ（ドライブが外れている）触らない
      if (!await ensureRoot(entry)) { await noteKept(entry.id, { action: 'kept', why: 'root-missing' }); return; }
      const list = await wt.worktreeList(entry.root);
      if (!list) return;
      const dir = await exists(entry.path);
      const registered = list.some((w) => sameDir(w.path, entry.path));
      if (entry.state === 'creating') { await rollbackCreating(entry); report.rolledBack.push(entry.id); return; }
      if (entry.state === 'removing') {
        // 片付けの途中で落ちた。rename の確かめで残った一時名を先に戻してから、フォルダーの有無で終わらせるか戻すか決める
        const restored = await restoreProbe(entry);
        if (restored.ok && !await exists(entry.path)) { await finishRemoval(entry, await containerFor(entry)); report.finished.push(entry.id); }
        else { await setState(entry.id, 'ready'); report.restored.push(entry.id); }
        return;
      }
      if (!dir) {
        await finishRemoval(entry, await containerFor(entry));
        report.dropped.push(entry.id);
      } else if (!registered) {
        if (entry.leftover === 'folder') {
          // 前の回でフォルダーだけ残った（自分が付けた印。登録は外れている）→ 消し直す（自動の片付けと同じく、失敗の後の待ちの間は試さない）
          if (!due(entry)) return;
          const r = await cleanupLeftovers(entry, await containerFor(entry));
          if (r.action === 'removed') report.dropped.push(entry.id);
          return;
        }
        // フォルダーはあるのに git が知らない（登録だけ外れた）。ブランチと台帳は container で片付けるが、
        // 中身は利用者のものかもしれないので触らない（空なら置き場ごと畳む）。半分消えた残りは settle の側で消しきる
        await finishRemoval(entry, await containerFor(entry));
        const names = await io.readdir(entry.path).catch(() => null);
        if (names && names.length === 0) await io.rmdir(entry.path).catch(() => {});
        report.dropped.push(entry.id);
      }
    }
  }

  // ---------------------------------------------------------------- 台帳の外（Issue #728）

  /** 台帳の項目が指すリポジトリの本体（repoDir）。重複は除く */
  const knownRepoDirs = () => [...new Map(Object.values(entries ?? {}).filter((e) => typeof e.repoDir === 'string' && e.repoDir)
    .map((e) => [fold(e.repoDir), slash(e.repoDir)])).values()];
  const pleiadDirOf = (repoDir) => `${path.dirname(slash(repoDir))}/${path.basename(slash(repoDir))}.pleiad`;

  /**
   * 置き場（<repo>.pleiad）の中の、台帳に無い Pleiad の形の作業場所（名前が pleiad-xxxx または旧名 ply-xxxx のフォルダー）を拾い直す。
   * 台帳の書き込みが落ちた・台帳を作り直した・古い版が作ったものなど。自動では消さない（中身が利用者の作業かもしれない）。
   * 画面に「台帳の外」として出し、人が片付けを押したときだけ cleanupStray が片付ける。
   * repoDirs を渡すと、台帳に無いリポジトリ（パネルで開いたもの）の置き場も見る。
   * 戻り: [{ id, path, repoDir, registered（git worktree list にある）, branch }]
   */
  async function discover({ repoDirs = [], only = false } = {}) {
    await load();
    const repos = new Map([...(only ? [] : knownRepoDirs()), ...repoDirs.filter(Boolean).map(slash)].map((d) => [fold(d), d]));
    const found = [];
    for (const repoDir of repos.values()) {
      const parent = pleiadDirOf(repoDir);
      const names = await io.readdir(parent, { withFileTypes: true }).catch(() => null);
      if (!names) continue;
      const list = (await exists(repoDir)) ? await wt.worktreeList(repoDir) : null;
      let loose = 0;
      for (const d of names) {
        if (!d.isDirectory() || !WORKTREE_ID_RE.test(d.name)) {
          // 作業のメモの置き場（<id>.tmp）・消す途中の一時名は、作業場所の一部
          if (!/^(?:pleiad|ply)-[0-9a-f]{4,12}(?:\.tmp|\.ply-removing|\.pleiad-removing)$/.test(d.name)) loose++;
          continue;
        }
        if (entries[d.name]) continue;
        const p = `${parent}/${d.name}`;
        const w = list?.find((x) => sameDir(x.path, p));
        const stray = { id: d.name, path: p, repoDir, registered: Boolean(w), branch: w?.branch ?? null };
        if (!strays.has(d.name)) await writeLog({ ev: 'stray', id: d.name, registered: stray.registered });
        strays.set(d.name, stray);
        found.push(stray);
      }
      // 置き場の直下に子が直に書いたファイル（作業の置き場の外）。数だけ残す（消さない）。パネルを開くたびに書かないよう、数が変わったときだけ
      if (loose && looseSeen.get(fold(repoDir)) !== loose) await writeLog({ ev: 'stray-files', count: loose });
      looseSeen.set(fold(repoDir), loose);
    }
    for (const [id, s] of [...strays]) if (entries[id] || (repos.has(fold(s.repoDir)) && !found.some((f) => f.id === id))) strays.delete(id);
    return found.map((s) => ({ ...s }));
  }

  /**
   * 人が「片付ける」を押した台帳の外の作業場所。
   *   - git に登録されていて、ブランチが pleiad/<id> → 台帳に戻し（adopted）、ふつうの片付け（settle）に任せる（未コミット・未取り込みは残る）
   *   - 登録が無く、直下に .git も無い（git が消しかけて落ちた残り）→ リンクを外してから消す
   *   - 登録が無く、直下に .git がある → 無傷の作業場所かもしれないので消さない（why: 'unregistered-git'）
   */
  async function cleanupStray(id, opts = {}) {
    await load();
    if (entries[id]) return settle(id, opts);
    const stray = strays.get(id);
    if (!stray || busyIds.has(id)) return { action: 'skip' };
    if (stray.registered) {
      if (stray.branch !== `pleiad/${id}`) return { action: 'kept', why: 'unowned' };
      const root = stray.repoDir;
      const tip = await wt.branchTip(root, stray.branch);
      const head = await git.headCommit(root);
      const base = tip && head ? await wt.mergeBase(root, head, tip) : null;
      if (!base) return { action: 'kept', why: 'unknown' };
      const current = await git.readGit(root, ['rev-parse', '--abbrev-ref', 'HEAD']);
      const name = current.ok ? current.stdout.trim() : '';
      const entry = { id, state: 'ready', purpose: 'task', repoDir: slash(stray.repoDir), root, origin: slash(stray.repoDir), sub: '', path: stray.path,
        branch: stray.branch, base, baseBranch: name && name !== 'HEAD' ? name : null,
        sessionId: null, parentSessionId: null, taskId: null, createdAt: now() - graceMs - 1, kept: false, adopted: true };
      if (!owned(entry)) return { action: 'kept', why: 'unowned' };
      await mutate((all) => { all[id] = entry; });
      strays.delete(id);
      await writeLog({ ev: 'adopted', id });
      return settle(id, opts);
    }
    if (await hasGitDir(stray.path)) return { action: 'kept', why: 'unregistered-git' };
    const shaped = { id, repoDir: stray.repoDir, root: stray.repoDir, path: stray.path, branch: `pleiad/${id}` };
    if (!owned(shaped)) return { action: 'kept', why: 'unowned' };
    busyIds.add(id);
    try {
      const links = await unlinkAll(stray.path, { io });
      if (!links.ok) { await writeLog({ ev: 'remove-failed', id, why: 'links', error: links.error }); return { action: 'failed', why: 'links', error: links.error }; }
      await io.rm(stray.path, { recursive: true, force: true }).catch(() => {});
      if (await exists(stray.path)) return { action: 'failed', why: 'busy' };
      await removeTmp(shaped);
      // ブランチは取り込み済みのときだけ外れる（branch -d）。未取り込みのブランチは残す
      if (await exists(stray.repoDir) && await wt.branchTip(stray.repoDir, shaped.branch)) await wt.branchDelete(stray.repoDir, shaped.branch).catch(() => false);
      strays.delete(id);
      await io.rmdir(path.dirname(stray.path)).catch(() => {});
      await writeLog({ ev: 'stray-removed', id });
      return { action: 'removed', kind: 'stray' };
    } finally { busyIds.delete(id); }
  }

  // ---------------------------------------------------------------- 台帳の外の自動の片付け

  /** 台帳の外の作業場所の、ガード・退避の印に使う名前（場所から決まる。台帳の id と重ならない） */
  const strayIdOf = (dir) => `stray-${crypto.createHash('sha1').update(fold(dir)).digest('hex').slice(0, STRAY_ID_HEX)}`;

  /** ガードに渡す、台帳の外の作業場所の仮の項目（作業場所の場所だけを見る） */
  const strayEntry = (w, repoDir) => ({ id: strayIdOf(w.path), state: 'ready', purpose: 'conversation', repoDir: slash(repoDir), root: slash(repoDir), origin: slash(w.path), sub: '',
    path: slash(w.path), branch: w.branch, base: null, baseBranch: null, sessionId: null, parentSessionId: null, taskId: null, createdAt: 0, kept: false });

  /**
   * 作業場所が最後に触られた時刻。作業場所の直下の項目（.git を除く）と、その作業場所の git の HEAD・reflog の更新時刻の最大。
   * 読めなければ null（触られていないと決めつけない）。深い所のファイルまでは歩かない（依存・ビルドの生成物が大きいので、直下の項目の更新で見る）
   */
  async function lastTouched(dir) {
    try {
      const times = [(await io.stat(dir)).mtimeMs];
      const names = (await io.readdir(dir)).slice(0, STRAY_TOP_ENTRIES_MAX);
      for (const name of names) {
        if (name === '.git') continue;
        const st = await io.lstat(path.join(dir, name)).catch(() => null);
        if (st) times.push(st.mtimeMs);
      }
      const marker = path.join(dir, '.git');
      let gitDir = marker;
      if ((await io.stat(marker)).isFile()) {
        const match = /^gitdir: (.+)$/m.exec(await io.readFile(marker, 'utf8'));
        if (!match) return null;
        gitDir = path.resolve(dir, match[1].trim());
      }
      const head = await io.stat(path.join(gitDir, 'HEAD')).catch(() => null);
      if (!head) return null;
      times.push(head.mtimeMs);
      const reflog = await io.stat(path.join(gitDir, 'logs', 'HEAD')).catch(() => null);
      if (reflog) times.push(reflog.mtimeMs);
      return Math.max(...times);
    } catch { return null; }
  }

  /** 台帳の外の取り込み先のコミット: 既定のブランチ（main・master・origin/HEAD の指す先）の手元とリモートの先頭と、本体の今の HEAD。リポジトリごとに 1 回 */
  async function strayTargets(repoDir) {
    const names = new Set(['main', 'master']);
    const sym = await git.readGit(repoDir, ['rev-parse', '--abbrev-ref', 'origin/HEAD']);
    const head = sym.ok ? sym.stdout.trim().replace(/^origin\//, '') : '';
    if (head && head !== 'HEAD' && wt.isSafeRev(`refs/heads/${head}`)) names.add(head);
    const oids = new Set([await git.headCommit(repoDir)]);
    for (const name of names) if (wt.isSafeRev(`refs/heads/${name}`)) oids.add(await wt.branchTip(repoDir, name));
    const remotes = await wt.remoteRefs(repoDir, null);
    for (const x of remotes?.remotes ?? []) if (names.has(x.ref.slice('refs/remotes/'.length).split('/').slice(1).join('/'))) oids.add(x.oid);
    return { oids: [...oids].filter(Boolean), hasRemotes: Boolean(remotes?.remotes?.length) };
  }

  /**
   * 台帳の外の作業場所の先頭（tip）が取り込み済みか。祖先（手元・リモートの既定のブランチ・本体の HEAD）→ リモートの統合ブランチ → 同じパッチ（cherry）→
   * squash で取り込まれた PR（gh。budget の分だけ）の順。分からなければ null（残す）
   */
  async function strayMerged(repoDir, tip, ctx) {
    if (!ctx.oids.length) return null;
    const unreached = await wt.countUnreachable(repoDir, tip, ctx.oids);
    if (unreached === 0) return { via: 'ancestor' };
    if (unreached == null) {
      for (const target of ctx.oids) if (await wt.isAncestor(repoDir, tip, target) === true) return { via: 'ancestor' };
    }
    const inside = (await wt.remotesContaining(repoDir, tip) ?? []).filter((x) => x.oid !== tip && !/^refs\/remotes\/[^/]+\/pleiad\//.test(x.ref));
    if (inside.length) return { via: 'remote' };
    for (const target of ctx.oids) {
      const base = await wt.mergeBase(repoDir, tip, target);
      if (base && (await wt.cherryMerged(repoDir, tip, base, target))?.merged) return { via: 'cherry' };
    }
    if (!ctx.hasRemotes || !HASH_RE.test(tip)) return null;
    const cached = strayPrs.get(tip);
    if (cached?.merged) return { via: 'pr', pr: cached.number ?? null };
    if (cached && now() - cached.at < prRecheckMs) return null;
    if (ctx.lookups.left-- <= 0) return null;
    const r = await prLookup({ root: repoDir, tip, entry: null }).catch(() => null);
    if (!r) return null;
    strayPrs.set(tip, { merged: r.merged === true, number: r.number ?? null, at: now() });
    return r.merged === true ? { via: 'pr', pr: r.number ?? null } : null;
  }

  /**
   * 台帳の外の作業場所を消す（無視された小さいファイルも含めて退避した後）。ブランチは消さない（Pleiad のものではない）。
   * 使っているものがあれば消さない。リンクを外せなければ消さない。掴まれていれば git を呼ばない（removeEntry と同じ手順）
   */
  async function removeStray(entry, snapshot, archived) {
    const g = await guard(entry, [], snapshot);
    if (g) return { action: 'kept', why: g };
    const restored = await restoreProbe(entry);
    if (!restored.ok) return { action: 'kept', why: 'busy' };
    if (!await unchanged(entry, archived)) return { action: 'failed', why: 'changed' };
    const links = await unlinkAll(entry.path, { io });
    if (!links.ok) return { action: 'failed', why: 'links', error: links.error };
    await unhold(entry).catch(() => {});
    const removed = await removeWithRetry(entry, async (root, dir) => {
      const again = await restoreProbe(entry);
      if (!again.ok) return { ok: false, busy: true, error: again.error };
      const probe = await probeMovable(dir);
      if (!probe.ok) return { ok: false, busy: true, error: probe.error };
      return removeForced(root, dir);
    });
    if (removed.ok) { await wt.worktreePrune(entry.root); return { action: 'removed' }; }
    // 登録が外れ、直下の .git も無い（git が消しかけて落ちた）なら残りを自分で消しきる。.git が残るなら触らない
    const list = await wt.worktreeList(entry.root);
    if (list && !list.some((w) => sameDir(w.path, entry.path)) && !await hasGitDir(entry.path)) {
      await io.rm(entry.path, { recursive: true, force: true }).catch(() => {});
      await wt.worktreePrune(entry.root);
      return await exists(entry.path) ? { action: 'failed', why: 'busy' } : { action: 'removed' };
    }
    return { action: 'failed', why: removed.busy ? 'busy' : 'git', error: removed.error };
  }

  /** 台帳の外の作業場所 1 つの点検と片付け。戻り: { action: 'removed' | 'kept' | 'failed', why? } */
  async function settleStray(w, repoDir, ctx, snapshot) {
    const entry = strayEntry(w, repoDir);
    if (w.bare) return { action: 'kept', why: 'bare' };
    // サブモジュールの本体（.git/modules/…）・ロックされたものは、持ち主が別にある
    if (/\/\.git\/modules\//i.test(slash(w.path))) return { action: 'kept', why: 'submodule' };
    if (w.locked) return { action: 'kept', why: 'locked' };
    if (!await exists(w.path)) return { action: 'kept', why: 'missing' };
    const touched = await lastTouched(w.path);
    if (touched == null) return { action: 'kept', why: 'idle-unknown' };
    if (now() - touched < strayIdleMs) return { action: 'kept', why: 'recent' };
    const g = await guard(entry, [], snapshot);
    if (g) return { action: 'kept', why: g };
    // 未コミット・未追跡（無視されていないもの）が 1 つでもあれば残す。未追跡を数えられなかった status は根拠にしない
    const status = await git.readStatus(w.path, { direct: true });
    if (!status?.oid || status.degraded) return { action: 'kept', why: 'unknown' };
    if (status.dirty > 0) return { action: 'kept', why: 'dirty' };
    const merged = await strayMerged(repoDir, status.oid, ctx);
    if (!merged) return { action: 'kept', why: 'unmerged' };
    const plan = await planIgnored(w.path);
    if (!plan) return { action: 'kept', why: 'unknown' };
    const shot = await wt.archiveWorktree(w.path, repoDir, entry.id, archiveStamp(now()),
      { id: entry.id, kind: 'stray', branch: w.branch, tip: status.oid }, plan);
    if (!shot) return { action: 'failed', why: 'archive' };
    const r = await removeStray(entry, snapshot, shot);
    if (r.action === 'removed') await writeLog({ ev: 'stray-auto-removed', path: slash(w.path), branch: w.branch ?? null, tip: status.oid, via: merged.via, ...(merged.pr ? { pr: merged.pr } : {}), archive: shot.ref, ignored: plan.extra.length });
    return r;
  }

  /**
   * 台帳に無い worktree（git worktree list にあるが台帳に無いもの。子・bot が git worktree add で直に作ったもの）を、次をすべて満たせば片付ける:
   * 未コミット・未追跡が無い / 先頭が取り込み先（既定のブランチ・本体の HEAD・リモート）に取り込み済み / 使っているものが無い（台帳のものと同じガード）/
   * 先頭（reflog）もファイルも strayIdleMs（既定 3 日）触られていない。消すときは無視された小さいファイルも含めて退避（隠し ref）し、ブランチは消さない。
   * 本体の作業ツリー・ロックされたもの・サブモジュールの本体（.git/modules）・bare は触らない。
   * リポジトリごとに strayCheckMs（既定 24 時間）に 1 回、作業場所ごとにも同じ間隔でしか見ない（片付け本体は 3 分おきに走るので、毎回は git を起こさない）。
   * 残した理由が前の回から変わったときだけ worktrees.log に残す（recent は作ったばかりのものが普通にあるので残さない）。
   * repoDir を渡すとそのリポジトリだけ。戻り: [{ path, action, why? }]
   */
  async function sweepStrays({ repoDir = null, snapshot, force = false } = {}) {
    await load();
    if (strayRunning) return [];
    strayRunning = true;
    const out = [];
    try {
      const repos = new Map((repoDir ? [slash(repoDir)] : knownRepoDirs()).map((d) => [fold(d), d]));
      let budget = straysPerSweep;
      const lookups = { left: prLookupsPerSweep };
      for (const [key, dir] of repos) {
        if (!force && now() - (straySweptAt.get(key) ?? -Infinity) < strayCheckMs) continue;
        if (!await exists(dir)) continue;
        const list = await wt.worktreeList(dir);
        if (!list) continue;
        let pending = false;
        let ctx = null;
        for (const w of list) {
          // 本体の作業ツリー・消えた登録（prune の仕事）・台帳にあるもの（settle の仕事）は見ない
          if (sameDir(w.path, dir) || w.prunable) continue;
          if (Object.values(entries).some((e) => insideDir(w.path, e.path) || insideDir(e.path, w.path))) continue;
          const pathKey = fold(w.path);
          if (busyIds.has(pathKey)) continue;
          if (!force && now() - (strayCheckedAt.get(pathKey) ?? -Infinity) < strayCheckMs) continue;
          if (budget <= 0) { pending = true; continue; }
          budget--;
          strayCheckedAt.set(pathKey, now());
          busyIds.add(pathKey);
          let r;
          try {
            ctx ??= { ...(await strayTargets(dir)), lookups };
            r = await settleStray(w, dir, ctx, snapshot);
          } catch (e) { r = { action: 'failed', why: 'error', error: String(e?.message ?? e).slice(0, 300) }; }
          finally { busyIds.delete(pathKey); }
          out.push({ path: slash(w.path), ...r });
          if (r.action === 'removed') { strayKept.delete(pathKey); continue; }
          const why = r.why ?? 'unknown';
          if (why !== 'recent' && strayKept.get(pathKey) !== why) {
            strayKept.set(pathKey, why);
            await writeLog({ ev: 'stray-kept', path: slash(w.path), why, ...(r.error ? { error: r.error } : {}) });
          }
        }
        if (!pending) straySweptAt.set(key, now());
      }
    } finally { strayRunning = false; }
    return out;
  }

  /**
   * 片付け（使っているものは残る）。起動の後・ターンの終わり・パネルを開いたときに呼ぶ。
   * root はその作業場所から作ったものだけ、repoDir はそのリポジトリ（同じ .git）から作ったものだけ（パネルを開いたときは、開いたリポジトリだけ）。
   * only（entry => boolean）はその述語が真のものだけ（ターンの終わり: そのターンが触った作業場所だけ）。only のときは退避の掃除（リポジトリ単位）は予約しない
   * 1 回ごとに集計（何件見て、省けた・点検した・git を何本起こしたか）を worktree-sweeps.log に 1 行残す（見た件数が 0 のときは残さない）
   */
  async function sweep({ root = null, repoDir = null, only = null, snapshot, releaseFor = () => [] } = {}) {
    await load();
    const out = [];
    const inScope = (e) => (!root || sameDir(e.root, root)) && (!repoDir || sameDir(e.repoDir, repoDir)) && (!only || only(e));
    const before = { ...stats };
    const spawnsBefore = git.gitSpawnCount();
    const startedAt = Date.now();
    // gh（PR の確かめ）を起こすのは 1 回の片付けで prLookupsPerSweep 本まで
    let lookupsLeft = prLookupsPerSweep;
    const allowLookup = () => lookupsLeft-- > 0;
    for (const entry of Object.values(entries)) {
      if (entry.state !== 'ready' || entry.kept || !inScope(entry) || now() - entry.createdAt < graceMs) continue;
      stats.considered++;
      // 1 つの失敗で、ほかの作業場所の片付けを止めない
      const r = await settle(entry.id, { release: releaseFor(entry), auto: true, snapshot, prLookups: allowLookup })
        .catch(async (e) => { await writeLog({ ev: 'settle-failed', id: entry.id, error: String(e?.message ?? e).slice(0, 300) }); return { action: 'failed', why: 'error' }; });
      out.push({ id: entry.id, ...r });
    }
    stats.sweeps++;
    if (out.length) {
      // 残した理由の内訳（unmerged・dirty・attached・artifacts など）
      const why = {};
      for (const r of out) { const w = keptWhy(r); if (w) why[w] = (why[w] ?? 0) + 1; }
      // git は、この間に起こされた分すべて（ほかの呼び出しを含む）。目安として読む
      const summary = { scope: only ? 'touched' : repoDir ? 'repo' : 'all', ms: Date.now() - startedAt, git: git.gitSpawnCount() - spawnsBefore,
        ...Object.fromEntries(Object.keys(stats).filter(k => k !== 'sweeps').map(k => [k, stats[k] - before[k]])),
        removed: out.filter(r => r.action === 'removed').length, ...(Object.keys(why).length ? { why } : {}) };
      log(`sweep summary ${JSON.stringify(summary)}`);
      await writeSweepLog(summary);
    }
    if (only) return out;
    // 台帳の外の作業場所（子・bot が git worktree add で直に作ったもの）。作業場所を絞った片付け（root）では見ない
    if (!root) await sweepStrays({ repoDir, snapshot }).catch((e) => writeLog({ ev: 'stray-sweep-failed', error: String(e?.message ?? e).slice(0, 300) }));
    for (const entry of Object.values(entries)) {
      if (entry.state !== 'ready' || !inScope(entry)) continue;
      const key = fold(entry.repoDir ?? entry.root);
      if (archiveQueued.has(key) || now() - (archiveSweptAt.get(key) ?? -Infinity) < ARCHIVE_SWEEP_MS) continue;
      archiveQueued.add(key);
      archiveQueue = archiveQueue.then(async () => {
        await yieldToEventLoop();
        archiveSweptAt.set(key, now());
        await pruneArchives(entry.root, archiveKeepMs, now());
      }).catch(() => {}).finally(() => archiveQueued.delete(key));
    }
    return out;
  }

  return {
    create, inspect, classify, settle, archive, reconcile, sweep, sweepStrays, owned, discover, cleanupStray,
    /** 台帳の外の作業場所（前の discover・reconcile で拾ったもの） */
    strays: () => [...strays.values()].map((s) => ({ ...s })),
    /** 自動の片付けの累計（省けた・点検した件数。本番では worktree-sweeps.log の 1 回ごとの行でも読める） */
    stats: () => ({ ...stats }),
    async list() { await load(); return Object.values(entries).map((e) => ({ ...e })); },
    async get(id) { await load(); return entries[id] ? { ...entries[id] } : null; },
    /** パスが台帳の worktree の中なら、その入口。作成・片付けの途中のものも返す */
    async byPath(p) { await load(); return Object.values(entries).map((e) => ({ ...e })).find((e) => insideDir(p, e.path)) ?? null; },
    /** 台帳にある id（読み込み済みのときだけ。画面の「未取り込み」の印に使う。同期） */
    ids() { return entries ? Object.values(entries).filter((e) => e.state !== 'creating').map((e) => ({ id: e.id, kept: Boolean(e.kept) })) : []; },
    /** パスが台帳の worktree の中なら、その入口（同期。読み込み済みのときだけ。一覧の行の印に使う） */
    lookup(p) { return entries ? Object.values(entries).find((e) => e.state !== 'creating' && insideDir(p, e.path)) ?? null : null; },
    /** 台帳のパス（ファイルのプレビューの基準。読み取りの許可には使わない） */
    paths() { return entries ? Object.values(entries).map((e) => e.path) : []; },
    /** 会話が使う作業場所（分けた場所の中の、元の cwd と同じサブフォルダー） */
    cwdOf(entry) { return entry.sub ? `${entry.path}/${entry.sub}` : entry.path; },
    /** 「残す」を押した／戻した */
    async keep(id, kept = true) { await mutate((all) => { if (all[id]) all[id].kept = Boolean(kept); }); },
    /** 取り込みを頼む相手など、台帳の項目の更新（owner のみ） */
    async update(id, patch) { await mutate((all) => { if (all[id]) for (const k of ['sessionId', 'parentSessionId', 'taskId', 'purpose']) if (k in patch) all[id][k] = patch[k]; }); },
    /** 作成・片付けの途中か */
    isBusy: (id) => busyIds.has(id),
  };
}
