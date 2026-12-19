// 委譲 worktree の片付け（core/worktrees.mjs）:
// cherry-pick・rebase で同じパッチが取り込まれたものを消す・`+` があれば残す・無視された生成物を守る・リンクを外せなければ消さない。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createWorktrees, blockedIgnoredFiles } from '../../core/worktrees.mjs';
import { branchTip } from '../../core/git-worktree.mjs';

export const name = 'worktrees-cleanup';
export const title = 'worktree の片付け: cherry の取り込み判定・生成物を残す・リンクを外せなければ消さない（一時リポジトリ）';

const sh = (cwd, ...args) => {
  try { return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim(); }
  catch (e) { throw new Error(`git ${args.join(' ')}: ${e.stderr || e.message}`); }
};
const exists = (p) => fs.stat(p).then(() => true, () => false);
const slash = (p) => p.replaceAll('\\', '/');

export default async function (t) {
  const scratch = slash(await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'pleiad-wtc-'))));
  try {
    const repo = `${scratch}/repo`;
    await fs.mkdir(repo, { recursive: true });
    sh(repo, 'init', '-q', '-b', 'main');
    // node_modules は末尾の / を付けない: Linux のシンボリックリンクは git にはファイルなので、`node_modules/` では無視されず未追跡に数えられる
    await fs.writeFile(`${repo}/.gitignore`, 'node_modules\ndist/\n.vite/\ntemporary/\ndata/\nbigcache/\n.gradle/\n');
    await fs.writeFile(`${repo}/a.txt`, 'a\n');
    sh(repo, 'add', '-A'); sh(repo, 'commit', '-q', '-m', 'init');

    let failUnlink = false;
    const io = { ...fs,
      unlink: async (p) => { if (failUnlink) throw Object.assign(new Error('injected unlink'), { code: 'EPERM' }); return fs.unlink(p); },
      rmdir: async (p) => { if (failUnlink) throw Object.assign(new Error('injected rmdir'), { code: 'EPERM' }); return fs.rmdir(p); },
    };
    const wts = createWorktrees({ dataDir: `${scratch}/data`, graceMs: 0, retryMs: [1], backoffMs: [1, 1], sleep: async () => {}, io });
    const made = async (id) => (await wts.create({ cwd: repo, sessionId: id })).entry;
    const commitIn = async (entry, file, text = `${file}\n`) => {
      await fs.writeFile(`${entry.path}/${file}`, text);
      sh(entry.path, 'add', '-A'); sh(entry.path, 'commit', '-q', '-m', file);
      return sh(entry.path, 'rev-parse', 'HEAD');
    };

    // ---- cherry: 同じパッチが取り込み先にあれば消す
    const picked = await made('picked');
    const pickedTip = await commitIn(picked, 'picked.txt');
    await fs.writeFile(`${repo}/main-before-pick.txt`, 'main\n');
    sh(repo, 'add', '-A'); sh(repo, 'commit', '-q', '-m', 'main-before-pick');
    sh(repo, 'cherry-pick', pickedTip);
    const beforePicked = await wts.inspect(await wts.get(picked.id));
    const rp = await wts.settle(picked.id);
    t.ok('cherry ですべて `-`: 同じパッチは取り込み済みとして消える（フォルダー・ブランチ・台帳）',
      rp.action === 'removed' && rp.kind === 'merged' && !(await exists(picked.path)) && !(await wts.get(picked.id)) && !(await branchTip(repo, picked.branch)), JSON.stringify(rp));
    t.ok('cherry で確かめた先頭は、照合の記録に残る先頭と同じ', beforePicked.patch?.tip === pickedTip && beforePicked.patch?.base === picked.base, JSON.stringify(beforePicked.patch));

    // ---- cherry: `+` があれば残す
    const plus = await made('plus');
    await commitIn(plus, 'plus.txt');
    const rplus = await wts.settle(plus.id);
    t.ok('cherry に `+` がある: 未取り込みのまま残す', rplus.action === 'kept' && rplus.kind === 'unmerged' && await exists(plus.path), JSON.stringify(rplus));
    sh(repo, 'cherry-pick', sh(plus.path, 'rev-parse', 'HEAD'));
    const rplus2 = await wts.settle(plus.id);
    t.ok('あとから同じパッチが入れば消える（lean の残す判定でも cherry を確かめる）', rplus2.action === 'removed' && !(await exists(plus.path)), JSON.stringify(rplus2));

    // ---- cherry: ベースが取り込み先から辿れなくても、パッチで判定する
    const rebased = await made('rebased');
    const rebasedTip = await commitIn(rebased, 'rebased.txt');
    const baseTree = sh(repo, 'rev-parse', `${rebased.base}^{tree}`);
    const newRoot = sh(repo, 'commit-tree', baseTree, '-m', 'recreated root');
    sh(repo, 'checkout', '-q', '--orphan', 'recreated-main', newRoot);
    sh(repo, 'reset', '-q', '--hard', newRoot);
    sh(repo, 'cherry-pick', rebasedTip);
    sh(repo, 'branch', '-q', '-f', 'main', 'HEAD');
    sh(repo, 'checkout', '-q', 'main');
    const rr = await wts.settle(rebased.id);
    t.ok('cherry: ベースが取り込み先から辿れなくても、同じパッチなら消える', rr.action === 'removed' && rr.kind === 'merged' && !(await exists(rebased.path)), JSON.stringify(rr));

    // ---- 無視された生成物: 取り込み済みの worktree を止める理由にしない（temporary/ のメモは退避の隠し ref に撮ってから消す）
    const art = await made('artifacts');
    await fs.mkdir(`${art.path}/temporary`, { recursive: true });
    await fs.writeFile(`${art.path}/temporary/note.txt`, 'keep me\n');
    const ra = await wts.settle(art.id);
    t.ok('生成物あり: 無視された temporary/ のファイルがあっても消える（退避の隠し ref に撮る）',
      ra.action === 'removed' && ra.kind === 'archived' && !(await exists(art.path)) && !(await wts.get(art.id)), JSON.stringify(ra));
    t.ok('退避の中に、無視されていた temporary/note.txt がある（戻せる）', ra.ref && sh(repo, 'show', `${ra.ref}:temporary/note.txt`) === 'keep me', JSON.stringify(ra));
    const art2 = await made('artifacts2');
    await fs.mkdir(`${art2.path}/temporary`, { recursive: true });
    await fs.writeFile(`${art2.path}/temporary/release-notes.md`, 'notes\n');
    await fs.mkdir(`${art2.path}/web/dist`, { recursive: true });
    await fs.writeFile(`${art2.path}/web/dist/out.js`, 'built\n');
    await fs.mkdir(`${art2.path}/mobile/android/.gradle`, { recursive: true });
    await fs.writeFile(`${art2.path}/mobile/android/.gradle/x.bin`, 'x\n');
    const rrnotes = await wts.settle(art2.id);
    t.ok('release-notes.md と、どの深さのビルド生成物・キャッシュだけなら、退避も要らず消える', rrnotes.action === 'removed' && rrnotes.kind === 'empty' && !rrnotes.ref && !(await exists(art2.path)), JSON.stringify(rrnotes));
    const empty = await made('emptyignored');
    await fs.mkdir(`${empty.path}/data`, { recursive: true });
    const re = await wts.settle(empty.id);
    t.ok('空の無視されたフォルダー（data/）だけなら、止める理由にならず消える', re.action === 'removed' && !re.ref && !(await exists(empty.path)), JSON.stringify(re));
    t.ok('Git の一覧で名前に含まれるバックスラッシュを区切りにしない',
      blockedIgnoredFiles(['temporary/dist\\memo']).length === 1);
    const big = await made('bigignored');
    await fs.mkdir(`${big.path}/bigcache`, { recursive: true });
    await fs.writeFile(`${big.path}/bigcache/huge.bin`, Buffer.alloc(3 * 1024 * 1024));
    await fs.writeFile(`${big.path}/bigcache/small.txt`, 'small\n');
    const rbig = await wts.settle(big.id);
    t.ok('大きすぎる無視されたファイルは退避に含めず（名前だけ本文に残す）、小さいものは含めて消える',
      rbig.action === 'removed' && rbig.kind === 'archived' && !(await exists(big.path))
      && sh(repo, 'show', `${rbig.ref}:bigcache/small.txt`) === 'small'
      && !sh(repo, 'ls-tree', '-r', '--name-only', rbig.ref).split('\n').includes('bigcache/huge.bin')
      && sh(repo, 'log', '-1', '--format=%B', rbig.ref).includes('bigcache/huge.bin'), JSON.stringify(rbig));
    const onlyBig = await made('onlybig');
    await fs.mkdir(onlyBig.path + '/temporary');
    await fs.writeFile(onlyBig.path + '/temporary/report.zip', Buffer.alloc(3 * 1024 * 1024));
    const skipped = await wts.settle(onlyBig.id);
    t.ok('上限を超えたファイルだけでも名前を退避して片付ける',
      skipped.action === 'removed' && skipped.ref && !(await exists(onlyBig.path))
      && sh(repo, 'log', '-1', '--format=%B', skipped.ref).includes('temporary/report.zip'), JSON.stringify(skipped));
    const rotating = await made('rotating');
    const folder = path.join(rotating.path, 'data');
    await fs.mkdir(folder);
    await fs.writeFile(path.join(folder, 'note.md'), 'memo');
    // 種類を返さないストレージで、退避と再照合の間だけログの入れ替わりが続き、リンク検査時には収まる。
    let failures = 0;
    io.readdir = async (dir, options) => {
      if (dir === folder && options?.withFileTypes && failures++ < 2) {
        throw Object.assign(new Error('log rotated'), { code: 'ENOENT', syscall: 'lstat' });
      }
      return fs.readdir(dir, options);
    };
    const held = await wts.settle(rotating.id);
    io.readdir = fs.readdir;
    t.ok('一覧の取得中にログが消えても同じ場所のメモを失わない',
      held.action === 'failed' && await exists(path.join(folder, 'note.md')), JSON.stringify(held));
    const pending = await wts.get(rotating.id);
    t.ok('一覧の取得失敗を記録して再試行を待つ', pending?.removeFailures === 1 && pending.retryAt != null);
    const denied = await made('denied');
    const memo = path.join(denied.path, 'data', 'note.md');
    await fs.mkdir(path.dirname(memo));
    await fs.writeFile(memo, 'memo');
    io.lstat = async file => {
      if (file === memo) throw Object.assign(new Error('denied'), { code: 'EACCES' });
      return fs.lstat(file);
    };
    const blocked = await wts.settle(denied.id);
    io.lstat = fs.lstat;
    t.ok('属性を読めないメモは作業場所ごと残す', blocked.action === 'failed' && await exists(denied.path)
      && await fs.readFile(memo, 'utf8') === 'memo' && !blocked.ref, JSON.stringify(blocked));
    const capture = await made('capture');
    const note = 'data/capture-debug.log/note.md';
    await fs.mkdir(path.dirname(path.join(capture.path, note)), { recursive: true });
    await fs.writeFile(path.join(capture.path, note), 'memo');
    const savedCapture = await wts.settle(capture.id);
    t.ok('ログ名のフォルダーの中にあるメモも退避する', savedCapture.action === 'removed' && savedCapture.ref
      && sh(repo, 'ls-tree', '--name-only', savedCapture.ref, note) === note
      && sh(repo, 'show', savedCapture.ref + ':' + note) === 'memo', JSON.stringify(savedCapture));
    const logs = await made('manylogs');
    const data = path.join(logs.path, 'data');
    await fs.mkdir(data);
    await fs.writeFile(path.join(data, 'note.txt'), 'memo');
    // 末尾から走査する。ログだけは一覧と属性を代用し、メモの退避は実際の Git で確かめる。
    const fileType = { isFile: () => true, isDirectory: () => false, isSymbolicLink: () => false };
    const entries = Array.from({ length: 50000 }, (_, i) => ({ ...fileType, name: i + '-debug.log' }));
    entries.push({ ...fileType, name: 'already-gone.txt' }); // 一覧取得後に消えた項目だけは飛ばす
    let logStats = 0;
    io.readdir = async (dir, options) => {
      const items = await fs.readdir(dir, options);
      return dir === data ? items.concat(options?.withFileTypes ? entries : entries.map(e => e.name)) : items;
    };
    io.lstat = async file => {
      if (file.endsWith('-debug.log')) { logStats++; return fileType; }
      return fs.lstat(file);
    };
    const savedMemo = await wts.settle(logs.id);
    io.readdir = fs.readdir;
    io.lstat = fs.lstat;
    t.ok('作り直せるログは個別に lstat しない', logStats === 0, String(logStats));
    t.ok('作り直せるログが5万件あっても後ろのメモを退避して片付ける',
      savedMemo.action === 'removed' && savedMemo.ref && sh(repo, 'ls-tree', '--name-only', savedMemo.ref, 'data/note.txt') === 'data/note.txt'
      && sh(repo, 'show', savedMemo.ref + ':data/note.txt') === 'memo', JSON.stringify(savedMemo));
    const race = await made('race');
    await fs.mkdir(race.path + '/temporary');
    await fs.writeFile(race.path + '/temporary/note.txt', 'first');
    io.lstat = async file => {
      const st = await fs.lstat(file);
      if (file.endsWith('note.txt')) await fs.writeFile(race.path + '/temporary/draft.txt', 'second');
      return st;
    };
    const changed = await wts.archive(race.id);
    io.lstat = fs.lstat;
    t.ok('一覧の取得後に追加された資料を消さない', changed.action !== 'removed' && await exists(race.path + '/temporary/draft.txt'));
    for (const file of process.platform === 'win32' ? ['dist'] : ['dist', 'a\\b']) {
      const item = await made('literal-' + file.length);
      await fs.mkdir(item.path + '/temporary');
      await fs.writeFile(item.path + '/temporary/' + file, 'memo');
      const saved = await wts.settle(item.id);
      t.ok('通常ファイルを元の名前で退避する ' + file, saved.ref && sh(repo, 'show', saved.ref + ':temporary/' + file) === 'memo');
    }

    // ---- リンクを外せない: 通常の削除ではフォルダー・ブランチ・台帳を残し、理由を残す。直ればやり直せる
    const linked = await made('links');
    const shared = `${scratch}/shared-node-modules`;
    await fs.mkdir(shared, { recursive: true });
    await fs.writeFile(`${shared}/keep.txt`, 'keep\n');
    await fs.symlink(shared, `${linked.path}/node_modules`, 'junction');
    failUnlink = true;
    const rl = await wts.settle(linked.id);
    const left = await wts.get(linked.id);
    t.ok('リンクを外せない: 消さず、ブランチとフォルダーとリンク先が残り、理由が台帳に入る',
      rl.action === 'failed' && rl.why === 'links' && await exists(linked.path) && await exists(`${shared}/keep.txt`) && (await branchTip(repo, linked.branch)) != null && left.removeWhy === 'links' && /unlink/.test(left.lastError ?? ''), JSON.stringify(rl));
    failUnlink = false;
    const retry = await wts.settle(linked.id);
    t.ok('リンクの失敗は「もう一度試す」の本体（settle）で再開できる', retry.action === 'removed' && !(await exists(linked.path)) && await exists(`${shared}/keep.txt`), JSON.stringify(retry));
  } finally {
    await fs.rm(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => {});
  }
}
