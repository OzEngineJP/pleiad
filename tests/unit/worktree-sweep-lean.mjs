// 自動の片付けが起こす git の本数を減らした分（core/worktrees.mjs の inspect・settle の省略）が、判定を変えていないこと。
//   - 判定の突き合わせ: 昔のやり方（status・rev-list base..tip・merge-base --is-ancestor を 1 つずつ）を git の CLI で書き直した「基準」と、
//     束ねた inspect（rev-list --count tip --not …）・settle の結果（ahead・merged・dirty・分類・unmergedVerified・消したか残したか）が、
//     変更なし・未追跡だけ・未取り込み・取り込み済み（今のブランチ・別のブランチ・ルートの HEAD だけ）・一部だけ取り込み・取り込み先の名前が消えた・切り離し・packed-refs で同じ
//   - 本数と省略: 変わっていなければ 0 本（作業場所のエージェントの git add・git status で index が書き換わっても）・取り込み先が進んだら 1 本・
//     取り込めば消える（省略が取り込みを隠さない）・カウンター（stats）と worktree-sweeps.log が読める・only は指した場所だけ
// 一時リポジトリ（本物の git）。起こした本数は core/git-info.mjs の gitSpawnCount で数える。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import * as git from '../../core/git-info.mjs';
import * as wtgit from '../../core/git-worktree.mjs';
import { createWorktrees } from '../../core/worktrees.mjs';

export const name = 'worktree-sweep-lean';
export const title = 'worktree の自動の片付け: 束ねた判定が昔の判定と同じ・変わっていなければ git を起こさない・取り込めば消える・カウンターと記録・only は指した場所だけ（一時リポジトリ）';

const sh = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
const exists = (p) => fs.stat(p).then(() => true, () => false);
const slash = (p) => p.replaceAll('\\', '/');
/** 失敗（終了コード 1 など）を例外にしない git。{ ok, code, out } */
const probe = (cwd, ...args) => {
  try { return { ok: true, code: 0, out: sh(cwd, ...args).trim() }; } catch (e) { return { ok: false, code: e.status, out: '' }; }
};

/** 昔の inspect の判定（status → rev-list base..tip → ブランチの先頭・ルートの HEAD への is-ancestor を 1 つずつ）を CLI で書き直したもの */
function oracle(entry) {
  const tip = sh(entry.path, 'rev-parse', 'HEAD').trim();
  const dirty = sh(entry.path, 'status', '--porcelain', '-uall').split('\n').filter(Boolean).length;
  const ahead = Number(sh(entry.root, 'rev-list', '--count', `${entry.base}..${tip}`).trim());
  let merged = ahead === 0;
  let verified = false;
  if (!merged) {
    const baseTip = entry.baseBranch ? probe(entry.root, 'rev-parse', '--verify', '-q', `refs/heads/${entry.baseBranch}`) : null;
    const rootHead = probe(entry.root, 'rev-parse', '--verify', '-q', 'HEAD');
    const targets = [baseTip?.ok ? baseTip.out : null, rootHead.ok ? rootHead.out : null].filter(Boolean);
    const ancestors = targets.map(target => probe(entry.root, 'merge-base', '--is-ancestor', tip, target).code);   // 0 祖先 / 1 違う / それ以外は失敗
    merged = ancestors.some(code => code === 0);
    verified = Boolean(rootHead.ok && (!entry.baseBranch || baseTip?.ok)) && ancestors.every(code => code === 1);
  }
  const kind = dirty === 0 && ahead === 0 ? 'empty' : dirty === 0 && merged ? 'merged' : 'unmerged';
  return { dirty, ahead, merged, verified, kind };
}

export default async function (t) {
  const scratch = slash(await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'pleiad-lean-'))));
  try {
    const repo = `${scratch}/repo`;
    await fs.mkdir(repo, { recursive: true });
    sh(repo, 'init', '-q', '-b', 'main');
    await fs.writeFile(`${repo}/a.txt`, 'a\n');
    sh(repo, 'add', '-A'); sh(repo, 'commit', '-q', '-m', 'init');
    sh(repo, 'branch', 'side');
    const wts = createWorktrees({ dataDir: `${scratch}/data`, retryMs: [1], sleep: async () => {}, graceMs: 0 });
    const made = async (id) => (await wts.create({ cwd: repo, sessionId: id })).entry;
    const commitIn = async (entry, file, message = file) => {
      await fs.writeFile(`${entry.path}/${file}`, `${file}\n`);
      sh(entry.path, 'add', '-A'); sh(entry.path, 'commit', '-q', '-m', message);
      return sh(entry.path, 'rev-parse', 'HEAD').trim();
    };
    const merge = (entry, ...flags) => sh(repo, 'merge', '-q', ...flags, '-m', `merge ${entry.id}`, entry.branch);
    const mainCommit = async (file) => { await fs.writeFile(`${repo}/${file}`, `${file}\n`); sh(repo, 'add', '-A'); sh(repo, 'commit', '-q', '-m', file); };

    // ---- 判定の突き合わせ
    const scenarios = [
      { name: '変更なし', expect: 'empty', counter: 'inspected', setup: async () => {} },
      { name: '未追跡のファイルだけ', expect: 'unmerged', counter: 'inspected', setup: async (e) => { await fs.writeFile(`${e.path}/note.txt`, 'wip\n'); } },
      { name: '未取り込みのコミット', expect: 'unmerged', counter: 'leanKept', setup: async (e) => { await commitIn(e, 'c1.txt'); } },
      { name: '未取り込みのコミット + 未追跡のファイル', expect: 'unmerged', counter: 'leanKept', setup: async (e) => { await commitIn(e, 'c2.txt'); await fs.writeFile(`${e.path}/note.txt`, 'wip\n'); } },
      { name: '元のブランチへ取り込み済み（ルートも同じブランチ）', expect: 'merged', counter: 'inspected', setup: async (e) => { await commitIn(e, 'c3.txt'); merge(e, '--no-ff'); } },
      { name: '取り込み済みでも未追跡のファイルがある', expect: 'unmerged', counter: 'inspected', setup: async (e) => { await commitIn(e, 'c4.txt'); merge(e, '--no-ff'); await fs.writeFile(`${e.path}/note.txt`, 'wip\n'); } },
      { name: '一部だけ取り込み（先頭は取り込まれていない）', expect: 'unmerged', counter: 'leanKept',
        setup: async (e) => { const first = await commitIn(e, 'c5a.txt'); await commitIn(e, 'c5b.txt'); sh(repo, 'merge', '-q', '--ff-only', first); } },
      { name: 'ルートが別のブランチにいても、元のブランチへ取り込み済み', expect: 'merged', counter: 'inspected',
        setup: async (e) => { await commitIn(e, 'c6.txt'); merge(e, '--ff-only'); sh(repo, 'switch', '-q', 'side'); }, teardown: async () => { sh(repo, 'switch', '-q', 'main'); } },
      { name: 'ルートの HEAD にだけ取り込み済み（元のブランチには入っていない）', expect: 'merged', counter: 'inspected',
        setup: async (e) => { await commitIn(e, 'c7.txt'); sh(repo, 'switch', '-q', 'side'); merge(e, '--no-ff'); }, teardown: async () => { sh(repo, 'switch', '-q', 'main'); } },
      { name: '取り込み先が進んだだけ（ワークツリーは未取り込みのコミット）', expect: 'unmerged', counter: 'leanKept', setup: async (e) => { await commitIn(e, 'c8.txt'); await mainCommit('moved8.txt'); } },
      { name: '切り離した HEAD（未取り込み）', expect: 'unmerged', counter: 'leanKept', setup: async (e) => { await commitIn(e, 'c9.txt'); sh(e.path, 'switch', '-q', '--detach'); } },
      { name: 'packed-refs の中のブランチ（未取り込み）', expect: 'unmerged', counter: 'leanKept', setup: async (e) => { await commitIn(e, 'c10.txt'); sh(repo, 'pack-refs', '--all'); } },
      { name: '取り込み先の名前が消えた（未取り込み。昔の確かめに戻る）', expect: 'unmerged', counter: 'inspected',
        setup: async (e) => { await commitIn(e, 'c11.txt'); sh(repo, 'branch', '-m', 'main', 'main2'); }, teardown: async () => { sh(repo, 'branch', '-m', 'main2', 'main'); } },
      { name: '取り込み先の名前が消えたが、ルートの HEAD に取り込み済み', expect: 'merged', counter: 'inspected',
        setup: async (e) => { await commitIn(e, 'c12.txt'); merge(e, '--ff-only'); sh(repo, 'branch', '-m', 'main', 'main2'); }, teardown: async () => { sh(repo, 'branch', '-m', 'main2', 'main'); } },
    ];
    for (const sc of scenarios) {
      const entry = await made(`lean-${scenarios.indexOf(sc)}`);
      await sc.setup(entry);
      const want = oracle(entry);
      const info = await wts.inspect(entry, { auto: true });
      const same = info.ok && info.ahead === want.ahead && info.merged === want.merged && info.dirty === want.dirty && wts.classify(info) === want.kind && info.unmergedVerified === want.verified;
      t.ok(`判定が昔と同じ: ${sc.name}`, want.kind === sc.expect && same, JSON.stringify({ want, info: { ok: info.ok, ahead: info.ahead, merged: info.merged, dirty: info.dirty, verified: info.unmergedVerified } }));
      const before = wts.stats();
      const result = await wts.settle(entry.id, { auto: true });
      const after = wts.stats();
      const gone = !(await exists(entry.path));
      if (want.kind === 'unmerged') {
        t.ok(`未取り込みは消さない: ${sc.name}`, result.action === 'kept' && result.kind === 'unmerged' && !gone && (await wtgit.branchTip(repo, entry.branch)) != null && (await wts.get(entry.id))?.state === 'ready', JSON.stringify(result));
      } else {
        t.ok(`変更なし・取り込み済みは消える: ${sc.name}`, result.action === 'removed' && result.kind === want.kind && gone && !(await wts.get(entry.id)), JSON.stringify(result));
      }
      t.ok(`どの経路で済ませたか（カウンター）: ${sc.name}`, after[sc.counter] - before[sc.counter] === 1 && after.noStamp === before.noStamp && after.retainedHit === before.retainedHit,
        JSON.stringify({ expected: sc.counter, before, after }));
      await sc.teardown?.();
      if (want.kind === 'unmerged') {
        // 残したものは、あとの場面に響かないよう取り込んで片付ける
        await fs.rm(`${entry.path}/note.txt`, { force: true });
        sh(entry.path, 'add', '-A');
        if (sh(entry.path, 'status', '--porcelain').trim()) sh(entry.path, 'commit', '-q', '-m', 'tidy');
        if (!sh(entry.path, 'branch', '--show-current').trim()) sh(entry.path, 'switch', '-q', entry.branch);
        probe(repo, 'merge', '-q', '--no-edit', entry.branch);
        await wts.settle(entry.id, { auto: true });
      }
    }

    // ---- 変わっていなければ git を起こさない・取り込み先が進めば 1 本・取り込めば消える
    const u = await made('lean-counters');
    await commitIn(u, 'u1.txt');
    const spawns = () => git.gitSpawnCount();
    let mark = spawns(), stat = wts.stats();
    const r1 = await wts.settle(u.id, { auto: true });
    t.ok('未取り込みの最初の回: 1 本の rev-list で残す', r1.action === 'kept' && wts.stats().leanKept - stat.leanKept === 1 && spawns() - mark === 1, JSON.stringify({ r1, spawns: spawns() - mark, stats: wts.stats() }));
    mark = spawns(); stat = wts.stats();
    const r2 = await wts.settle(u.id, { auto: true });
    t.ok('次の回: 何も変わっていなければ git を起こさない（retainedHit）', r2.action === 'kept' && spawns() - mark === 0 && wts.stats().retainedHit - stat.retainedHit === 1, JSON.stringify({ spawns: spawns() - mark, stats: wts.stats() }));
    // 作業場所のエージェントが git add・git status をしても（index が書き換わる）、省略は外れない
    await fs.writeFile(`${u.path}/staged.txt`, 'x\n');
    sh(u.path, 'add', 'staged.txt');
    sh(u.path, 'status');
    mark = spawns(); stat = wts.stats();
    const r3 = await wts.settle(u.id, { auto: true });
    t.ok('エージェントの git add・git status（index の書き換え）で省略は外れない', r3.action === 'kept' && spawns() - mark === 0 && wts.stats().retainedHit - stat.retainedHit === 1, JSON.stringify({ spawns: spawns() - mark, stats: wts.stats() }));
    // 取り込み先が進んだ → 1 本の rev-list で済ませ、その次はまた 0 本
    await mainCommit('moved-u.txt');
    mark = spawns(); stat = wts.stats();
    const r4 = await wts.settle(u.id, { auto: true });
    t.ok('取り込み先のブランチが進んだ回: 全部の点検に進まず 1 本で残す', r4.action === 'kept' && spawns() - mark === 1 && wts.stats().leanKept - stat.leanKept === 1 && wts.stats().inspected === stat.inspected, JSON.stringify({ spawns: spawns() - mark, stats: wts.stats() }));
    mark = spawns();
    await wts.settle(u.id, { auto: true });
    t.ok('その次の回は 0 本', spawns() - mark === 0);
    // 省略が取り込みを隠さない: 取り込んだ（未コミットのファイルを片付けたうえで）→ 消える
    sh(u.path, 'reset', '-q');
    await fs.rm(`${u.path}/staged.txt`);
    merge(u, '--no-ff');
    const r5 = await wts.settle(u.id, { auto: true });
    t.ok('取り込んだら、直前まで省略されていた場所も消える（フォルダー・ブランチ・台帳）', r5.action === 'removed' && r5.kind === 'merged' && !(await exists(u.path)) && !(await wtgit.branchTip(repo, u.branch)) && !(await wts.get(u.id)), JSON.stringify(r5));

    // ---- 変更なし・未追跡だけの場所は、今までどおり毎回点検する（印は付けない）
    const d = await made('lean-dirty');
    await fs.writeFile(`${d.path}/draft.txt`, 'draft\n');
    await wts.settle(d.id, { auto: true });
    mark = spawns(); stat = wts.stats();
    const rd = await wts.settle(d.id, { auto: true });
    t.ok('未追跡のファイルだけの場所は、省略せず点検し直す（残す・消さない）', rd.action === 'kept' && wts.stats().inspected - stat.inspected === 1 && wts.stats().retainedHit === stat.retainedHit && spawns() - mark === 2, JSON.stringify({ rd, spawns: spawns() - mark, stats: wts.stats() }));

    // ---- 自動でない settle（人の操作）は省略を使わない
    const m = await made('lean-manual');
    await commitIn(m, 'm1.txt');
    await wts.settle(m.id, { auto: true });
    mark = spawns(); stat = wts.stats();
    const rm = await wts.settle(m.id);
    t.ok('人が頼んだ片付け（auto でない）は、省略せずに全部確かめる', rm.action === 'kept' && rm.kind === 'unmerged' && rm.info?.ahead === 1 && wts.stats().retainedHit === stat.retainedHit && spawns() - mark > 0, JSON.stringify({ rm, spawns: spawns() - mark }));

    // ---- only: 指した場所だけ・記録
    const a = await made('lean-only-a'), b = await made('lean-only-b'), c = await made('lean-only-c');
    for (const [entry, file] of [[a, 'oa.txt'], [b, 'ob.txt'], [c, 'oc.txt']]) await commitIn(entry, file);
    const logFile = `${scratch}/data/worktree-sweeps.log`;
    stat = wts.stats();
    const part = await wts.sweep({ only: entry => entry.id === b.id });
    const afterPart = wts.stats();
    t.ok('only: 指した作業場所だけを見る', part.length === 1 && part[0].id === b.id && afterPart.considered - stat.considered === 1, JSON.stringify({ part, stat, afterPart }));
    const nothing = await wts.sweep({ only: () => false });
    t.ok('only: 何にも当たらなければ何も見ず、記録も増やさない', nothing.length === 0 && wts.stats().considered === afterPart.considered && wts.stats().sweeps === afterPart.sweeps + 1);
    const lines = (await fs.readFile(logFile, 'utf8')).split('\n').filter(Boolean).map(line => JSON.parse(line));
    const last = lines.at(-1);
    t.ok('1 回ごとの集計が worktree-sweeps.log に 1 行残る（範囲・時間・git の本数・省略と点検の件数・消した数）',
      last.scope === 'touched' && typeof last.ms === 'number' && typeof last.git === 'number' && last.leanKept === 1 && last.inspected === 0 && last.retainedHit === 0 && last.removed === 0 && typeof last.at === 'string', JSON.stringify(last));
    const full = await wts.sweep();
    const fullLast = (await fs.readFile(logFile, 'utf8')).split('\n').filter(Boolean).map(line => JSON.parse(line)).at(-1);
    t.ok('全部の片付け: 範囲は all・見た件数が集計に出る（省略できたもの）', fullLast.scope === 'all' && full.length >= 3 && fullLast.retainedHit >= 1 && fullLast.removed === 0, JSON.stringify(fullLast));
    const repoOnly = await wts.sweep({ repoDir: repo });
    const repoLast = (await fs.readFile(logFile, 'utf8')).split('\n').filter(Boolean).map(line => JSON.parse(line)).at(-1);
    t.ok('リポジトリを指した片付け: 範囲は repo', repoOnly.length >= 3 && repoLast.scope === 'repo', JSON.stringify(repoLast));

    // 後始末: 残した場所はテストの一時フォルダーごと消える（worktree の登録は一時リポジトリの中）
    for (const entry of [a, b, c, d, m]) { sh(entry.path, 'add', '-A'); if (sh(entry.path, 'status', '--porcelain').trim()) sh(entry.path, 'commit', '-q', '-m', 'tidy'); }
  } finally {
    await fs.rm(`${scratch}/repo.pleiad`, { recursive: true, force: true }).catch(() => {});
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}
