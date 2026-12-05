// worktree（git worktree）の台帳・作成・片付け（docs/design.md「worktree」）。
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
const REMOVE_RETRY_MS = [200, 500, 1000, 2000];
const LINK_WALK_LIMIT_MS = 120_000;
/** 作ったばかりのものを、使われていない（予約の前）と見て自動で消さない時間 */
const NEW_GRACE_MS = 60_000;
/** rename の確かめで使う一時の名前の語尾（落ちても分かるよう、フォルダー名から決まる） */
const PROBE_SUFFIX = '.ply-removing';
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
 * 依存（node_modules）とビルドの生成物だけ。temporary/ の下は利用者のメモや検証の出力が入るので残し、
 * リリースの作業が毎回作り直す temporary/release-notes.md だけ例外にする。
 */
export const disposableIgnoredFile = (file) => {
  const p = slash(file).replace(/^\/+/, '');
  if (p === 'temporary/release-notes.md') return true;
  const parts = p.split('/').filter(Boolean);
  if (parts.includes('node_modules')) return true;
  // output/・.playwright-cli/ は可視化や撮った画面が入りうるので、生成物として残す
  if (['dist', '.vite', 'out', 'dist-desktop', '_site'].includes(parts[0])) return true;
  return p === 'web/generated' || p.startsWith('web/generated/');
};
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

/** 画面・エージェントへ返す形（台帳の中の秘密は無いが、内部の状態は出さない） */
export const publicEntry = (e) => ({
  id: e.id, branch: e.branch, path: e.path, origin: e.origin, root: e.root, baseBranch: e.baseBranch ?? null, purpose: e.purpose,
  sessionId: e.sessionId ?? null, parentSessionId: e.parentSessionId ?? null, taskId: e.taskId ?? null, createdAt: e.createdAt, kept: Boolean(e.kept), state: e.state,
});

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
  remove = wt.worktreeRemove, removeForced = wt.worktreeRemoveForced, pruneArchives = wt.pruneArchiveRefs } = {}) {
  const file = path.join(dataDir, 'worktrees.json');
  const logFile = path.join(dataDir, 'worktrees.log');
  const sweepLogFile = path.join(dataDir, 'worktree-sweeps.log');
  let entries = null;          // id -> entry
  let chain = Promise.resolve();
  const busyIds = new Set();   // 作成・片付けの途中の id（同じものを二重に動かさない）
  const retained = new Map();
  /**
   * 自動の片付け（settle の auto）が 1 つの作業場所をどう済ませたかの累計。本番で「点検を省けているか」を読むためのもの（stats() と worktree-sweeps.log）。
   *   retainedHit: 前の回から何も動いていないので、git を起こさずに残した / leanKept: 1 本の rev-list で未取り込みと確かめて残した
   *   inspected: 全部の点検（status など数本）に進んだ / noStamp: ファイルの印が取れない形（reftable など）で、省略が使えなかった
   *   backoff: 消すのに失敗した後の待ちで飛ばした
   */
  const stats = { sweeps: 0, considered: 0, retainedHit: 0, leanKept: 0, inspected: 0, noStamp: 0, backoff: 0 };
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
    const candidates = [probeName(entry.path), `${trimEnd(entry.path)}.pleiad-removing`];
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
      const pick = `ply-${crypto.randomBytes(2).toString('hex')}`;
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
      await mutate(() => { entry.state = 'ready'; });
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
    const optional = work => work.catch(e => { if (e.code === 'ENOENT') return null; throw e; });
    const stat = file => optional(io.stat(file, { bigint: true }));
    try {
      const [child, root, reftable] = await Promise.all([gitDir(entry.path), gitDir(entry.root), stat(path.join(common, 'reftable'))]);
      if (reftable || !insideDir(child, path.join(common, 'worktrees'))) return null;
      const heads = await Promise.all([child, root].map(dir => io.readFile(path.join(dir, 'HEAD'), 'utf8')));
      const refs = new Set([...heads.map(head => /^ref: (.+)$/.exec(head.trim())?.[1]), entry.baseBranch && `refs/heads/${entry.baseBranch}`].filter(Boolean));
      const refFiles = [...refs];
      if (refFiles.some(ref => !ref.startsWith('refs/heads/') || ref.includes('..') || ref.includes('\\'))) return null;
      const files = [...[child, root].map(dir => path.join(dir, 'config.worktree')),
        ...['packed-refs', 'config', 'shallow', 'info/grafts'].map(file => path.join(common, file))];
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
      return { key: JSON.stringify([child, root, ...heads, ...tips, ...fileStamps]), tip, commit: tipCommit && /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(tipCommit) ? tipCommit : null,
        rootHead: /^ref: (refs\/heads\/.+)$/.exec(rootHeadText)?.[1] ?? rootHeadText };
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
  async function inspect(entry, { files = false, auto = false } = {}) {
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
    let unmergedVerified = false;
    let patch = null;
    let targets = [];
    if (!merged) {
      const unreached = await wt.countUnreachable(entry.root, tip, mergeSources(entry));
      if (unreached != null) {
        merged = unreached === 0;
      } else {
        targets = await mergeTargets(entry, run);
        const ancestors = await run(targets.map(target => () => wt.isAncestor(entry.root, tip, target)));
        merged = ancestors.some(r => r === true);
      }
      if (!merged) {
        // チェリーピック・リベースでコミットが作り直された取り込み。ベースが取り込み先から辿れなくても、
        // ベース以降のすべてのコミットが upstream に同じパッチであれば取り込み済み。`+` が 1 つでもあれば残す
        if (!targets.length) targets = await mergeTargets(entry, run);
        let allRejected = targets.length > 0;
        for (const target of targets) {
          const cherry = await wt.cherryMerged(entry.root, tip, entry.base, target);
          if (cherry?.merged) {
            merged = true;
            patch = { tip, base: entry.base, upstream: target, at: now() };
            break;
          }
          if (!cherry) allRejected = false;
        }
        if (!merged && allRejected) unmergedVerified = true;
      }
    }
    const out = { exists: true, ok: true, dirty: status.dirty, ahead, merged, tip, branch: status.branch, at: entry.createdAt, ...(patch ? { patch } : {}) };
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
    if (auto) out.unmergedVerified = unmergedVerified;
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
      let ok = (await wt.branchDelete(entry.root, entry.branch)) || (container && await wt.branchDeleteContained(entry.root, entry.branch, tip, container));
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
    if (!keepEntry) await mutate((all) => { delete all[entry.id]; });
    await io.rmdir(path.dirname(entry.path)).catch(() => {});
    log(`worktree removed ${entry.id}`);
    return { action: 'removed', branchLeft };
  }

  /**
   * 消す。kind は classify の結果（'empty' | 'merged'）。archive は退避の撮影の結果（退避して消すとき）。
   * 戻り: { action: 'removed' | 'kept' | 'failed', why? }。失敗したら台帳は ready に戻し、フォルダーはそのまま
   */
  async function removeEntry(entry, { kind, release: releasing = [], archived = null, snapshot }) {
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
    if (!container && kind === 'merged') container = await containerFor(entry);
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
  async function settle(id, { release: releasing = [], auto = false, snapshot } = {}) {
    await load();
    const entry = entries[id];
    if (!entry || entry.state !== 'ready' || busyIds.has(id)) return { action: 'skip' };
    // 「残す」の印は、自動の片付けでは消さない（sweep が先に外すが、settle を直接呼ばれても同じ。消すのは人が頼んだ片付けだけ）
    if (auto && entry.kept) return { action: 'kept', why: 'kept' };
    if (auto && !due(entry)) { stats.backoff++; return { action: 'skip', why: 'backoff' }; }
    busyIds.add(id);
    try {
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
      // 1. 前の回から参照もファイルも動いていない（未取り込みと確かめた印のまま）→ git を起こさない
      if (stamp && retained.get(id) === stamp.key) { stats.retainedHit++; return { action: 'kept', kind: 'unmerged' }; }
      retained.delete(id);
      // 2. 動いた（取り込み先が進んだ・コミットが増えた）→ 1 本の rev-list で「どの取り込み先からも辿れないコミットがある」と確かめられれば、残す。
      //    残す判断だけに使う（消す・分からないは下の全部の点検へ進む）ので、古い・食い違う結果になっても消すのが遅れるだけで、消し過ぎない。
      //    tip がベースのコミットそのもの（変更なし・未コミットのファイルだけ）なら、辿れないコミットは無いので起こさない
      if (stamp?.tip && stamp.commit !== entry.base) {
        const unreached = await wt.countUnreachable(entry.root, stamp.tip, mergeSources(entry));
        if (unreached != null && unreached > 0) {
          // 祖先ではなくても、チェリーピック・リベースで同じパッチが入っていることがある。
          // lean の残す判定でも cherry を確かめ、同じパッチなら下の全部の点検（削除）へ進める
          let patchMerged = false;
          for (const target of mergeTargetRefs(entry, stamp.rootHead)) {
            if ((await wt.cherryMerged(entry.root, stamp.tip, entry.base, target))?.merged) { patchMerged = true; break; }
          }
          if (!patchMerged) {
            stats.leanKept++;
            if (stamp.key === (await retainedStamp(entry))?.key) retained.set(id, stamp.key);
            return { action: 'kept', kind: 'unmerged' };
          }
        }
      }
      if (auto) stats.inspected++;
      const info = await inspect(entry, { auto });
      const kind = classify(info);
      if (info.patch) await mutate((all) => { if (all[id]) all[id].patch = info.patch; });
      if (kind === 'artifacts') await setState(id, 'ready', { holdReason: 'artifacts', artifactFiles: info.artifacts ?? [] });
      else if (entry.holdReason === 'artifacts') await setState(id, 'ready', { holdReason: undefined, artifactFiles: undefined });
      // コミットが未取り込みなら、未ステージのファイルだけが変わっても削除対象にはならない。
      // 作業ファイルの差分だけで残したものや、判定できなかったものは次も点検する。
      if (stamp && info.unmergedVerified && stamp.key === (await retainedStamp(entry))?.key) retained.set(id, stamp.key);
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
      const result = await removeEntry(entry, { kind, release: releasing, snapshot });
      return { ...result, kind };
    } finally { busyIds.delete(id); }
  }

  /**
   * 退避して消す。作業ツリー全体（未追跡を含む。.gitignore のものは含めない）を隠し ref（refs/pleiad/archive/<id>/<時刻>）に撮り、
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
      const ignored = await wt.ignoredFiles(entry.path);
      const artifacts = blockedIgnoredFiles(ignored ?? []);
      if (ignored == null || artifacts.length) return { action: 'kept', why: 'artifacts', artifacts };
      const shot = await wt.archiveWorktree(entry.path, entry.root, entry.id, archiveStamp(now()),
        { id: entry.id, base: entry.base, baseBranch: entry.baseBranch, origin: entry.origin, purpose: entry.purpose, sessionId: entry.sessionId, parentSessionId: entry.parentSessionId, taskId: entry.taskId });
      if (!shot) return { action: 'failed', why: 'archive' };
      const [again, archivedTree] = await Promise.all([git.snapshotTree(entry.path), wt.treeOf(entry.root, shot.commit)]);
      if (!again || again !== archivedTree) return { action: 'failed', why: 'changed' };
      const result = await removeEntry(entry, { kind: 'archived', release: releasing, archived: shot });
      return { ...result, ref: shot.ref };
    } finally { busyIds.delete(id); }
  }

  // ---------------------------------------------------------------- 台帳と git の突き合わせ

  /**
   * 起動時の突き合わせ。作成中のまま残ったものは巻き戻し、片付けの途中で落ちたものは終わらせる（フォルダーが無ければ登録とブランチを外し、
   * あれば通常の状態に戻す）。フォルダーも登録も無いものは台帳から外す。リポジトリが読めない（ドライブが外れている）ものは触らない
   */
  async function reconcile() {
    await load();
    const report = { rolledBack: [], finished: [], dropped: [], restored: [] };
    for (const entry of Object.values(entries)) {
      if (!owned(entry)) continue;
      const rootOk = await exists(entry.root);
      if (!rootOk) continue;
      const list = await wt.worktreeList(entry.root);
      if (!list) continue;
      const dir = await exists(entry.path);
      const registered = list.some((w) => sameDir(w.path, entry.path));
      if (entry.state === 'creating') { await rollbackCreating(entry); report.rolledBack.push(entry.id); continue; }
      if (entry.state === 'removing') {
        // 片付けの途中で落ちた。rename の確かめで残った一時名を先に戻してから、フォルダーの有無で終わらせるか戻すか決める
        const restored = await restoreProbe(entry);
        if (restored.ok && !await exists(entry.path)) { await finishRemoval(entry, await containerFor(entry)); report.finished.push(entry.id); }
        else { await setState(entry.id, 'ready'); report.restored.push(entry.id); }
        continue;
      }
      if (!dir) {
        await finishRemoval(entry, await containerFor(entry));
        report.dropped.push(entry.id);
      } else if (!registered) {
        if (entry.leftover === 'folder') {
          // 前の回でフォルダーだけ残った（自分が付けた印。登録は外れている）→ 消し直す（自動の片付けと同じく、失敗の後の待ちの間は試さない）
          if (!due(entry)) continue;
          const r = await cleanupLeftovers(entry, await containerFor(entry));
          if (r.action === 'removed') report.dropped.push(entry.id);
          continue;
        }
        // フォルダーはあるのに git が知らない（登録だけ外れた）。ブランチと台帳は container で片付けるが、
        // 中身は利用者のものかもしれないので触らない（空なら置き場ごと畳む）。半分消えた残りは settle の側で消しきる
        await finishRemoval(entry, await containerFor(entry));
        const names = await io.readdir(entry.path).catch(() => null);
        if (names && names.length === 0) await io.rmdir(entry.path).catch(() => {});
        report.dropped.push(entry.id);
      }
    }
    return report;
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
    for (const entry of Object.values(entries)) {
      if (entry.state !== 'ready' || entry.kept || !inScope(entry) || now() - entry.createdAt < graceMs) continue;
      stats.considered++;
      out.push({ id: entry.id, ...(await settle(entry.id, { release: releaseFor(entry), auto: true, snapshot })) });
    }
    stats.sweeps++;
    if (out.length) {
      // git は、この間に起こされた分すべて（ほかの呼び出しを含む）。目安として読む
      const summary = { scope: only ? 'touched' : repoDir ? 'repo' : 'all', ms: Date.now() - startedAt, git: git.gitSpawnCount() - spawnsBefore,
        ...Object.fromEntries(Object.keys(stats).filter(k => k !== 'sweeps').map(k => [k, stats[k] - before[k]])),
        removed: out.filter(r => r.action === 'removed').length };
      log(`sweep summary ${JSON.stringify(summary)}`);
      await writeSweepLog(summary);
    }
    if (only) return out;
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
    create, inspect, classify, settle, archive, reconcile, sweep, owned,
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
