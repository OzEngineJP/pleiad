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
import { fileURLToPath } from 'node:url';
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
    if (!merged) {
      // 今の本体は、祖先でなくても同じパッチが取り込み先にあれば取り込み済みにする（cherry-pick・rebase）
      merged = targets.some(target => {
        const cherry = probe(entry.root, 'cherry', target, tip, entry.base);
        return cherry.ok && cherry.out.split('\n').filter(Boolean).every(line => line.startsWith('- '));
      });
    }
    verified = !merged && targets.length > 0 && ancestors.every(code => code === 1)
      && targets.every(target => probe(entry.root, 'cherry', target, tip, entry.base).ok);
  }
  const kind = dirty === 0 && ahead === 0 ? 'empty' : dirty === 0 && merged ? 'merged' : 'unmerged';
  return { dirty, ahead, merged, verified, kind };
}

/**
 * この試験が git に許す時間（読みの上限）。本体は 4 秒（READ_TIMEOUT）だが、試験は一時リポジトリの小さな git しか起こさないので、
 * 4 秒を超えるのは PC が重いとき（4 本並列の試験・ほかの作業）の起動の遅れだけ。注入の手順（node の中継を挟むので 1 回の git が 2 回の起動）は特に遅く、
 * 注入していない呼び出しまで本物の時間切れになると、確かめたい失敗（degraded・rev-list の失敗…）とは別の「分からない」になって判定が崩れる。
 * 本物の時間切れを確かめる手順（status が止まる場面）だけ、上限を本体の値に戻す
 */
const LOAD_PROOF_READ_TIMEOUT_MS = 30_000;

export default async function (t) {
  const scratch = slash(await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'pleiad-lean-'))));
  git.setReadTimeout(LOAD_PROOF_READ_TIMEOUT_MS);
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
    t.ok('未取り込みの最初の回: rev-list と cherry の 2 本で残す', r1.action === 'kept' && wts.stats().leanKept - stat.leanKept === 1 && spawns() - mark === 2, JSON.stringify({ r1, spawns: spawns() - mark, stats: wts.stats() }));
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
    // 取り込み先が進んだ → rev-list と cherry の 2 本で済ませ、その次はまた 0 本
    await mainCommit('moved-u.txt');
    mark = spawns(); stat = wts.stats();
    const r4 = await wts.settle(u.id, { auto: true });
    t.ok('取り込み先のブランチが進んだ回: 全部の点検に進まず 2 本で残す', r4.action === 'kept' && spawns() - mark === 2 && wts.stats().leanKept - stat.leanKept === 1 && wts.stats().inspected === stat.inspected, JSON.stringify({ spawns: spawns() - mark, stats: wts.stats() }));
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

    // ================= 読み直しの指摘への対応 =================
    const waitFor = async (cond, ms = 15_000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await cond()) return true; await new Promise(resolve => setTimeout(resolve, 25)); } return false; };

    // ---- 「残す」の印（kept）は、自動の片付けでは消えない（settle(auto) の直接呼び出しも・only も・全部の sweep も）
    {
      const k1 = await made('lean-keep-empty');   // 変更なし（印が無ければ消える）
      const k2 = await made('lean-keep-merged');  // 取り込み済み（印が無ければ消える）
      await commitIn(k2, 'keep2.txt'); merge(k2, '--no-ff');
      await wts.keep(k1.id); await wts.keep(k2.id);
      stat = wts.stats(); mark = spawns();
      const rk = await wts.settle(k1.id, { auto: true });
      t.ok('残す印: settle(auto) を直接呼んでも消さない（点検も git も起こさない）', rk.action === 'kept' && rk.why === 'kept' && await exists(k1.path) && wts.stats().inspected === stat.inspected && spawns() === mark, JSON.stringify(rk));
      const ro = await wts.sweep({ only: entry => entry.id === k1.id || entry.id === k2.id });
      t.ok('残す印: sweep({ only }) は印の付いた場所を見ない（結果に入らず・数えず・消さない）', ro.length === 0 && wts.stats().considered === stat.considered && await exists(k1.path) && await exists(k2.path), JSON.stringify({ ro, stat, now: wts.stats() }));
      const rf = await wts.sweep();
      t.ok('残す印: 全部の sweep も消さない', !rf.some(r => r.id === k1.id || r.id === k2.id) && await exists(k1.path) && await exists(k2.path), JSON.stringify(rf));
      await wts.keep(k1.id, false); await wts.keep(k2.id, false);
      const rn = await wts.sweep({ only: entry => entry.id === k1.id || entry.id === k2.id });
      t.ok('印を外すと、同じ場所が消える（止めていたのは印だけ）', rn.length === 2 && rn.every(r => r.action === 'removed') && !(await exists(k1.path)) && !(await exists(k2.path)), JSON.stringify(rn));
    }

    // ---- 失敗の注入: status の時間切れ・rev-list の失敗・取り込み先のルートが無い・ルートの HEAD が無い。どれも消す側へ傾かない
    // 試験用の git（tests/lib/proxy-git.mjs）は、普段は本物へ渡し、決めた呼び出しだけ失敗・停止させる。各場面は「失敗の間は残す → 直れば本来の判定どおり」の 2 段で確かめる（注入が効いていたことの対照）
    {
      const HERE = path.dirname(fileURLToPath(import.meta.url));
      const PROXY = path.resolve(HERE, '..', 'lib', 'proxy-git.mjs');
      const ctlFile = `${scratch}/proxy-ctl.json`;
      const savedCtl = process.env.PROXY_GIT_CTL;
      const under = async (rules, work) => {
        await fs.writeFile(ctlFile, JSON.stringify({ rules }));
        process.env.PROXY_GIT_CTL = ctlFile;
        git.setGitBin(process.execPath, { args: [PROXY] });
        try { return await work(); } finally {
          git.setGitBin(process.env.PLEIAD_GIT_BIN || null);
          if (savedCtl === undefined) delete process.env.PROXY_GIT_CTL; else process.env.PROXY_GIT_CTL = savedCtl;
        }
      };
      const settleUnder = (rules, entry) => under(rules, () => wts.settle(entry.id, { auto: true }));
      const intact = async (entry) => (await exists(entry.path)) && (await wts.get(entry.id))?.state === 'ready' && (await wtgit.branchTip(repo, entry.branch)) != null;
      const mergedEntry = async (id, { untracked = false } = {}) => {
        const entry = await made(id);
        await commitIn(entry, `${id}.txt`); merge(entry, '--no-ff');
        if (untracked) await fs.writeFile(`${entry.path}/wip-${id}.txt`, 'wip\n');
        return entry;
      };
      const STATUS_NORMAL = [{ sub: 'status', has: ['--untracked-files=normal'], exit: 1 }];
      const STATUS_ALL = [{ sub: 'status', exit: 1 }];
      const REVLIST_ALL = [{ sub: 'rev-list', exit: 1 }];
      const REVLIST_NOT = [{ sub: 'rev-list', re: ' --not ', exit: 1 }];
      const REVLIST_NOT_AND_MERGEBASE = [...REVLIST_NOT, { sub: 'merge-base', exit: 128 }, { sub: 'cherry', exit: 128 }];

      // status（未追跡あり）だけが失敗: 未追跡なしの status に落ちる → degraded → unknown
      const f1 = await mergedEntry('lean-fail-status-normal');
      const i1 = await under(STATUS_NORMAL, () => wts.inspect(f1, { auto: true }));
      t.ok('status が失敗して未追跡なしに落ちた結果には degraded の印が付き、unknown に分類される', i1.ok === true && i1.degraded === true && wts.classify(i1) === 'unknown', JSON.stringify(i1));
      const r1 = await settleUnder(STATUS_NORMAL, f1);
      t.ok('status（未追跡あり）が失敗: 取り込み済み・変更なしに見えても消さない（unknown）', r1.action === 'kept' && r1.kind === 'unknown' && await intact(f1), JSON.stringify(r1));
      const rr1 = await wts.settle(f1.id, { auto: true });
      t.ok('失敗が直れば、取り込み済みとして消える（対照）', rr1.action === 'removed' && rr1.kind === 'merged' && !(await exists(f1.path)), JSON.stringify(rr1));

      // 未追跡のファイルがある場所: 落ちた status は未追跡を数えないので「変更なし」に見える。消す根拠にしない
      const f1b = await mergedEntry('lean-fail-status-untracked', { untracked: true });
      const wip1b = `${f1b.path}/wip-lean-fail-status-untracked.txt`;
      const r1b = await settleUnder(STATUS_NORMAL, f1b);
      t.ok('未追跡のファイルがある場所で status が落ちても、消さない（未追跡のファイルも残る）', r1b.action === 'kept' && r1b.kind === 'unknown' && await intact(f1b) && await exists(wip1b), JSON.stringify(r1b));
      const rr1b = await wts.settle(f1b.id, { auto: true });
      t.ok('失敗が直れば、未追跡のファイルが数えられて未取り込みとして残す（対照）', rr1b.action === 'kept' && rr1b.kind === 'unmerged' && await exists(wip1b), JSON.stringify(rr1b));
      await fs.rm(wip1b);
      const rr1c = await wts.settle(f1b.id, { auto: true });
      t.ok('未追跡のファイルを片付ければ消える（対照）', rr1c.action === 'removed' && !(await exists(f1b.path)), JSON.stringify(rr1c));

      // status が全部失敗
      const f2 = await mergedEntry('lean-fail-status-all');
      const r2 = await settleUnder(STATUS_ALL, f2);
      t.ok('status が全部失敗: 消さない（unknown）', r2.action === 'kept' && r2.kind === 'unknown' && await intact(f2), JSON.stringify(r2));
      const rr2 = await wts.settle(f2.id, { auto: true });
      t.ok('失敗が直れば消える（対照）', rr2.action === 'removed' && !(await exists(f2.path)), JSON.stringify(rr2));

      // status が本物の時間切れ（READ_TIMEOUT 4 秒）。止めた後に未追跡なしの status が走れても、BUSY で起こされなくても、どちらも消さない
      const f3 = await mergedEntry('lean-fail-status-hang', { untracked: true });
      const wip3 = `${f3.path}/wip-lean-fail-status-hang.txt`;
      git.setReadTimeout(null);   // 本体の上限（4 秒）に戻す。止まった status がこの上限で止められることを確かめる手順なので、ここだけ
      let r3;
      try { r3 = await settleUnder([{ sub: 'status', has: ['--untracked-files=normal'], hang: true }], f3); } finally { git.setReadTimeout(LOAD_PROOF_READ_TIMEOUT_MS); }
      t.ok('status が時間切れ（本物の上限）でも消さない（未追跡のファイルも残る）', r3.action === 'kept' && r3.kind === 'unknown' && await intact(f3) && await exists(wip3), JSON.stringify(r3));
      await waitFor(() => git.placeGuard.alive(git.placeGuard.placeOf(f3.path)) === 0);
      git.placeGuard.reset();
      const rr3 = await wts.settle(f3.id, { auto: true });
      t.ok('時間切れが直れば、未追跡のファイルが数えられて残す（対照）', rr3.action === 'kept' && rr3.kind === 'unmerged', JSON.stringify(rr3));
      await fs.rm(wip3);
      const rr3b = await wts.settle(f3.id, { auto: true });
      t.ok('未追跡のファイルを片付ければ消える（対照）', rr3b.action === 'removed' && !(await exists(f3.path)), JSON.stringify(rr3b));

      // rev-list が全部失敗
      const f4 = await mergedEntry('lean-fail-revlist-all');
      const r4 = await settleUnder(REVLIST_ALL, f4);
      t.ok('rev-list が全部失敗: 消さない（unknown）', r4.action === 'kept' && r4.kind === 'unknown' && await intact(f4), JSON.stringify(r4));
      const rr4 = await wts.settle(f4.id, { auto: true });
      t.ok('失敗が直れば消える（対照）', rr4.action === 'removed' && !(await exists(f4.path)), JSON.stringify(rr4));

      // `rev-list --not` だけが失敗: 昔の確かめ（merge-base）に戻って同じ答えになる
      const f5 = await made('lean-fail-not-unmerged');
      await commitIn(f5, 'f5.txt');
      const want5 = await wts.inspect(f5, { auto: true });
      const got5 = await under(REVLIST_NOT, () => wts.inspect(f5, { auto: true }));
      t.ok('rev-list --not が失敗しても、昔の確かめで同じ判定（未取り込み・確かめ済み）', got5.ok && got5.ahead === want5.ahead && got5.merged === want5.merged && got5.unmergedVerified === want5.unmergedVerified && got5.merged === false && wts.classify(got5) === 'unmerged', JSON.stringify({ want5, got5 }));
      const r5 = await settleUnder(REVLIST_NOT, f5);
      t.ok('rev-list --not が失敗: 未取り込みは残す', r5.action === 'kept' && r5.kind === 'unmerged' && await intact(f5), JSON.stringify(r5));
      const f5b = await mergedEntry('lean-fail-not-merged');
      const r5b = await settleUnder(REVLIST_NOT, f5b);
      t.ok('rev-list --not が失敗しても、取り込み済みは昔の確かめで見つかって消える（同じ答え）', r5b.action === 'removed' && r5b.kind === 'merged' && !(await exists(f5b.path)), JSON.stringify(r5b));

      // `rev-list --not` と merge-base が失敗: 取り込みを確かめられないので、残す
      const f6 = await made('lean-fail-both-unmerged');
      await commitIn(f6, 'f6.txt');
      const r6 = await settleUnder(REVLIST_NOT_AND_MERGEBASE, f6);
      t.ok('取り込みを確かめる git が全部失敗: 未取り込みのコミットは残す', r6.action === 'kept' && await intact(f6), JSON.stringify(r6));
      const f6b = await mergedEntry('lean-fail-both-merged');
      const r6b = await settleUnder(REVLIST_NOT_AND_MERGEBASE, f6b);
      t.ok('取り込みを確かめる git が全部失敗: 取り込み済みでも確かめられない間は消さない（遅れるだけ）', r6b.action === 'kept' && await intact(f6b), JSON.stringify(r6b));
      const rr6b = await wts.settle(f6b.id, { auto: true });
      t.ok('失敗が直れば消える（対照）', rr6b.action === 'removed' && !(await exists(f6b.path)), JSON.stringify(rr6b));

      // 取り込み先のルートが無くなる（ドライブが外れた・移された）
      const f7 = await mergedEntry('lean-fail-root-gone');
      const away = `${scratch}/repo-away`;
      await fs.rename(repo, away);
      let r7;
      try { r7 = await wts.settle(f7.id, { auto: true }); } finally { await fs.rename(away, repo); }
      // 本体ごと無い（リポジトリの場所が分からない）ときは、点検の前に root-missing で残す（Issue #728。前は点検して unknown）
      t.ok('取り込み先のルートが無くなっても、作業場所は消さない（root-missing）', r7.action === 'kept' && (r7.why === 'root-missing' || r7.kind === 'unknown') && await intact(f7), JSON.stringify(r7));
      const rr7 = await wts.settle(f7.id, { auto: true });
      t.ok('ルートが戻れば消える（対照）', rr7.action === 'removed' && !(await exists(f7.path)), JSON.stringify(rr7));

      // ルートの HEAD がまだ無い（git checkout --orphan の直後）: 未取り込みのコミットは消さない
      const f8 = await made('lean-fail-head-unborn');
      await commitIn(f8, 'f8.txt');
      sh(repo, 'checkout', '-q', '--orphan', 'orphan-f8');
      let i8, r8, unborn;
      try {
        unborn = !probe(repo, 'rev-parse', '--verify', '-q', 'HEAD').ok;
        i8 = await wts.inspect(f8, { auto: true });
        r8 = await wts.settle(f8.id, { auto: true });
      } finally { sh(repo, 'checkout', '-q', '-f', 'main'); }
      t.ok('ルートの HEAD が無くても、未取り込みのコミットは未取り込みと判定する', unborn && i8.ok && i8.merged === false && wts.classify(i8) === 'unmerged', JSON.stringify({ unborn, i8 }));
      t.ok('ルートの HEAD が無くても、未取り込みの場所は消さない', r8.action === 'kept' && r8.kind === 'unmerged' && await intact(f8), JSON.stringify(r8));
      merge(f8, '--no-ff');
      const rr8 = await wts.settle(f8.id, { auto: true });
      t.ok('取り込めば消える（対照）', rr8.action === 'removed' && !(await exists(f8.path)), JSON.stringify(rr8));

      // 失敗の間に押し込んだ規則は、後の呼び出しに残らない
      const after = await wts.inspect(await made('lean-fail-after'), { auto: true });
      t.ok('注入を外した後は本物の git に戻っている', after.ok === true && after.degraded === undefined, JSON.stringify(after));
    }

    // ---- 追跡しているファイルの変更だけ（未コミット・ahead 0）: 取り込み済み（ahead 0 は merged 扱い）と読んでも、消さない・印も付けない
    {
      const tr = await made('lean-tracked');
      await fs.writeFile(`${tr.path}/a.txt`, 'changed\n');
      const trWant = oracle(tr);
      const trInfo = await wts.inspect(tr, { auto: true });
      t.ok('追跡しているファイルの変更だけ: 判定が昔と同じ（dirty 1・ahead 0・未取り込み扱い）', trWant.dirty === 1 && trWant.ahead === 0 && trWant.kind === 'unmerged' && trInfo.ok && trInfo.dirty === 1 && trInfo.ahead === 0 && wts.classify(trInfo) === 'unmerged', JSON.stringify({ trWant, trInfo }));
      for (const phase of ['未ステージ', '未ステージ（2 回目）']) {
        stat = wts.stats(); mark = spawns();
        const rt = await wts.settle(tr.id, { auto: true });
        const now = wts.stats();
        t.ok(`追跡しているファイルの変更だけ（${phase}）: 毎回点検し直して残す（省略の印を付けない）`, rt.action === 'kept' && rt.kind === 'unmerged' && now.inspected - stat.inspected === 1 && now.retainedHit === stat.retainedHit && now.leanKept === stat.leanKept && spawns() - mark === 2 && await exists(tr.path), JSON.stringify({ rt, stat, now, spawns: spawns() - mark }));
      }
      sh(tr.path, 'add', 'a.txt');
      stat = wts.stats();
      const rs = await wts.settle(tr.id, { auto: true });
      t.ok('追跡しているファイルの変更だけ（ステージ済み）: 同じく残して、印は付けない', rs.action === 'kept' && rs.kind === 'unmerged' && wts.stats().retainedHit === stat.retainedHit && await exists(tr.path), JSON.stringify(rs));
      sh(tr.path, 'checkout', 'HEAD', '--', 'a.txt');
      const rd2 = await wts.settle(tr.id, { auto: true });
      t.ok('変更を捨てれば（変更なし）消える（対照）', rd2.action === 'removed' && rd2.kind === 'empty' && !(await exists(tr.path)), JSON.stringify(rd2));
    }

    // ---- 省略の印が付いた後に、ルート・作業場所の HEAD を切り替えても、取り込みを隠さない（印が外れて見つかる）
    {
      const hs = await made('lean-headswitch-root');
      await commitIn(hs, 'hs-root.txt');
      await wts.settle(hs.id, { auto: true });
      mark = spawns(); stat = wts.stats();
      const h2 = await wts.settle(hs.id, { auto: true });
      t.ok('（前提）ルートの HEAD を切り替える前: 印が付いていて git を起こさない', h2.action === 'kept' && spawns() - mark === 0 && wts.stats().retainedHit - stat.retainedHit === 1, JSON.stringify({ h2, spawns: spawns() - mark }));
      sh(repo, 'switch', '-q', 'side'); merge(hs, '--no-ff');   // ルートの HEAD を替え、その HEAD にだけ取り込む（元のブランチ main には入らない）
      stat = wts.stats();
      let h3;
      try { h3 = await wts.settle(hs.id, { auto: true }); } finally { sh(repo, 'switch', '-q', 'main'); }
      t.ok('ルートの HEAD を切り替えたら印は外れ、取り込みが見つかって消える', h3.action === 'removed' && h3.kind === 'merged' && wts.stats().retainedHit === stat.retainedHit && !(await exists(hs.path)), JSON.stringify({ h3, stat, now: wts.stats() }));

      const hc = await made('lean-headswitch-child');
      const hcTip = await commitIn(hc, 'hs-child.txt');
      await wts.settle(hc.id, { auto: true });
      mark = spawns(); stat = wts.stats();
      const c2 = await wts.settle(hc.id, { auto: true });
      t.ok('（前提）作業場所の HEAD を切り替える前: 印が付いていて git を起こさない', c2.action === 'kept' && spawns() - mark === 0 && wts.stats().retainedHit - stat.retainedHit === 1, JSON.stringify({ c2, spawns: spawns() - mark }));
      sh(hc.path, 'switch', '-q', '--detach', 'main');   // 作業場所の HEAD を、取り込み先（main の先頭）へ切り替える
      stat = wts.stats();
      const c3 = await wts.settle(hc.id, { auto: true });
      // 取り込み先の先頭へ切り替えた場所は「変更なし」（empty）。昔の点検（印なし）でも同じ判定。コミットを持つブランチは消さずに残る（branchLeft）
      t.ok('作業場所の HEAD を切り替えたら印は外れ、点検し直されて（印で省かれず）場所だけ消える', c3.action === 'removed' && c3.kind === 'empty' && c3.branchLeft === true && wts.stats().retainedHit === stat.retainedHit && wts.stats().inspected - stat.inspected === 1 && !(await exists(hc.path)), JSON.stringify({ c3, stat, now: wts.stats() }));
      t.ok('切り替える前のブランチの未取り込みのコミットは、ブランチに残る（失われない）', (await wtgit.branchTip(repo, hc.branch)) === hcTip, JSON.stringify({ hcTip, branch: hc.branch }));
    }

    // ---- worktree-sweeps.log: 上限（48 KB）を超えたら新しい半分だけ残す・以後も上限の中・常に 1 行 1 JSON
    {
      const cap = 48 * 1024;
      const base = JSON.stringify({ at: 'seed-0000', pad: '' }).length + 1;
      const seed = Array.from({ length: 491 }, (_, i) => `${JSON.stringify({ at: `seed-${String(i).padStart(4, '0')}`, pad: 'x'.repeat(100 - base) })}\n`).join('');
      await fs.writeFile(logFile, seed);
      t.ok('（前提）種の記録は上限の手前（1 行 100 バイト × 491 行）', Buffer.byteLength(seed) === 49_100 && Buffer.byteLength(seed) < cap);
      await wts.sweep({ only: entry => entry.id === a.id });
      const text = await fs.readFile(logFile, 'utf8');
      const rows = text.split('\n').filter(Boolean).map(line => { try { return JSON.parse(line); } catch { return null; } });
      const seeds = rows.filter(row => String(row?.at).startsWith('seed-'));
      const firstSeed = seeds.length ? Number(String(seeds[0].at).slice(5)) : -1;
      t.ok('上限を超えたら、新しい半分だけ残る（上限の中・全行が JSON・末尾は改行）', Buffer.byteLength(text) <= cap && rows.every(Boolean) && text.endsWith('\n') && seeds.length > 150 && seeds.length < 300, JSON.stringify({ size: Buffer.byteLength(text), rows: rows.length, seeds: seeds.length }));
      t.ok('残るのは新しい側（古い行の先頭は消え、半分より後ろから続く）', firstSeed >= 200 && firstSeed <= 300 && seeds.at(-1)?.at === 'seed-0490', JSON.stringify({ firstSeed, last: seeds.at(-1)?.at }));
      t.ok('今の 1 回分の集計の行は残っている（最後の行）', rows.at(-1)?.scope === 'touched' && typeof rows.at(-1)?.ms === 'number' && typeof rows.at(-1)?.git === 'number', JSON.stringify(rows.at(-1)));
      let maxSize = 0, shrank = false, prev = Buffer.byteLength(text);
      for (let i = 0; i < 600 && !shrank; i++) {   // 1 回分は約 160 バイト。半分（約 24 KB）から上限まで 150 回ほどで届く
        await wts.sweep({ only: entry => entry.id === a.id });
        const size = (await fs.stat(logFile)).size;
        if (size < prev) shrank = true;
        maxSize = Math.max(maxSize, size); prev = size;
      }
      const tail = (await fs.readFile(logFile, 'utf8'));
      const tailRows = tail.split('\n').filter(Boolean).map(line => { try { return JSON.parse(line); } catch { return null; } });
      t.ok('その後も上限を超えない・もう一度切り詰められる・全行が JSON', maxSize <= cap && shrank && tailRows.every(Boolean) && tail.endsWith('\n') && tailRows.every(row => row.scope === 'touched' || String(row.at).startsWith('seed-')), JSON.stringify({ maxSize, shrank, rows: tailRows.length, bad: tailRows.filter(row => !row).length }));
    }

    // 後始末: 残した場所はテストの一時フォルダーごと消える（worktree の登録は一時リポジトリの中）
    for (const entry of [a, b, c, d, m]) { sh(entry.path, 'add', '-A'); if (sh(entry.path, 'status', '--porcelain').trim()) sh(entry.path, 'commit', '-q', '-m', 'tidy'); }
  } finally {
    git.setReadTimeout(null);   // 同じワーカーの次の試験へ持ち越さない
    await fs.rm(`${scratch}/repo.pleiad`, { recursive: true, force: true }).catch(() => {});
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}
