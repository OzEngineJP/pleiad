// 台帳の外の worktree（子・bot が git worktree add で直に作ったもの）の自動の片付け（core/worktrees.mjs の sweepStrays）。
// 次をすべて満たしたときだけ消える: 未コミット・未追跡が無い / 取り込み済み / 使っているものが無い / HEAD もファイルも 3 日触られていない。
// どれか 1 つでも欠ければ残る。消えるときもブランチは残り、退避の隠し ref が残る。ロック・サブモジュールの本体・本体の作業ツリーは触らない（一時リポジトリ）
import fs from 'node:fs/promises';
import path from 'node:path';
import { withWorktreesEnv, sh, exists, slash } from '../lib/worktrees-env.mjs';
import { branchTip } from '../../core/git-worktree.mjs';

export const name = 'worktrees-strays';
export const title = '台帳の外の worktree の自動の片付け: 4 条件を全部満たせば消す・1 つ欠ければ残す・ブランチは残す・ロック/サブモジュール/本体は触らない・24 時間に 1 回';

const DAY_MS = 24 * 60 * 60 * 1000;
const readLog = async (dataDir) => (await fs.readFile(`${dataDir}/worktrees.log`, 'utf8').catch(() => '')).split('\n').filter(Boolean).map((l) => JSON.parse(l));

export default async function (t) {
  await withWorktreesEnv(async ({ scratch, realRepo, dataDir, make }) => {
    const base = slash(await fs.realpath(scratch));
    const origin = `${base}/origin.git`;
    sh(base, 'init', '-q', '--bare', '-b', 'main', origin);
    sh(realRepo, 'remote', 'add', 'origin', origin);
    sh(realRepo, 'push', '-q', '-u', 'origin', 'main');

    let offset = 0;
    const prMerged = new Set();
    const busyDirs = new Set();
    const io = { ...fs };
    const wts = make({ io, graceMs: 0, now: () => Date.now() + offset, prLookupsPerSweep: 10,
      users: async (entry) => ({ busy: busyDirs.has(slash(entry.path).toLowerCase()) ? ['shell'] : [], attached: [] }),
      prLookup: async ({ tip }) => (prMerged.has(tip) ? { merged: true, number: 7 } : { merged: false }) });
    // 台帳に 1 つ載せて、Pleiad が知っているリポジトリにする（台帳のものは、この片付けの対象外）
    const ledgered = (await wts.create({ cwd: realRepo, sessionId: 'ledgered' })).entry;
    await wts.keep(ledgered.id);

    const place = `${base}/repo.worktrees`;
    const add = (dir, ...args) => { sh(realRepo, 'worktree', 'add', '-q', ...args, dir); return dir; };
    const commitIn = async (dir, file) => { await fs.writeFile(`${dir}/${file}`, `${file}\n`); sh(dir, 'add', '-A'); sh(dir, 'commit', '-q', '-m', file); return sh(dir, 'rev-parse', 'HEAD').trim(); };

    const clean = add(`${place}/clean`, '-b', 'feat-clean');
    await fs.mkdir(`${clean}/node_modules/pkg`, { recursive: true });
    await fs.writeFile(`${clean}/node_modules/pkg/index.js`, 'x\n');
    const inTemporary = add(`${realRepo}/temporary/worktrees/nested`, '-b', 'feat-nested');
    const detached = add(`${place}/detached`, '--detach');
    const dirty = add(`${place}/dirty`, '-b', 'feat-dirty');
    await fs.writeFile(`${dirty}/core/a.mjs`, 'changed\n');
    const untracked = add(`${place}/untracked`, '-b', 'feat-untracked');
    await fs.writeFile(`${untracked}/new.txt`, 'new\n');
    const unmerged = add(`${place}/unmerged`, '-b', 'feat-unmerged');
    await commitIn(unmerged, 'only-here.txt');
    const squashed = add(`${place}/squashed`, '-b', 'feat-squashed');
    prMerged.add(await commitIn(squashed, 'squashed.txt'));
    const busy = add(`${place}/busy`, '-b', 'feat-busy');
    busyDirs.add(busy.toLowerCase());
    const locked = add(`${place}/locked`, '-b', 'feat-locked');
    sh(realRepo, 'worktree', 'lock', locked);
    const module = add(`${base}/host/.git/modules/extract-lex`, '-b', 'feat-module');
    const fresh = add(`${place}/touched`, '-b', 'feat-touched');
    const reflogTouched = add(`${place}/reflog`, '-b', 'feat-reflog');

    const sweep = (opts = {}) => wts.sweepStrays({ force: true, ...opts });
    const resultOf = (out, dir) => out.find((r) => r.path === dir);
    const gone = async (dir) => !(await exists(dir));

    // ---- 作ったばかり: 取り込み済み・変更なしでも、3 日触られていないという条件を欠くので消さない
    let out = await sweep();
    t.ok('作ったばかり（取り込み済み・変更なし・使っているものなし）は消さない', await exists(clean) && await exists(detached) && await exists(inTemporary) && resultOf(out, clean)?.why === 'recent', JSON.stringify(out));
    t.ok('「作ったばかり」は記録に残さない（普通にあるので記録が膨らむ）', !(await readLog(dataDir)).some((e) => e.ev === 'stray-kept' && e.why === 'recent'));

    // ---- 3 日たった（時計を進める）。ふれた印は、直下の項目と reflog で見る
    offset = 4 * DAY_MS;
    const recentTime = new Date(Date.now() + offset - 60 * 60 * 1000);
    await fs.utimes(`${fresh}/core`, recentTime, recentTime);
    const reflogFile = `${sh(reflogTouched, 'rev-parse', '--absolute-git-dir').trim()}/logs/HEAD`;
    await fs.utimes(reflogFile, recentTime, recentTime);

    out = await sweep();
    const by = (dir) => resultOf(out, dir);
    t.ok('4 条件をすべて満たすもの（node_modules があっても）は消える。置き場が本体の中（temporary/worktrees）でも、ブランチの無い（detached）ものでも',
      by(clean)?.action === 'removed' && await gone(clean) && by(inTemporary)?.action === 'removed' && await gone(inTemporary)
      && by(detached)?.action === 'removed' && await gone(detached), JSON.stringify(out));
    t.ok('消してもブランチは消さない（Pleiad のものではない）', await branchTip(realRepo, 'feat-clean') != null && await branchTip(realRepo, 'feat-nested') != null);
    t.ok('消す前に退避の隠し ref を撮る', sh(realRepo, 'for-each-ref', 'refs/pleiad/archive/').includes('refs/pleiad/archive/stray-'));
    t.ok('squash で取り込まれた PR（先頭が同じ PR が取り込み済み）は消える', by(squashed)?.action === 'removed' && await gone(squashed), JSON.stringify(by(squashed)));
    t.ok('未コミットの変更があれば残す', by(dirty)?.why === 'dirty' && await fs.readFile(`${dirty}/core/a.mjs`, 'utf8') === 'changed\n', JSON.stringify(by(dirty)));
    t.ok('未追跡のファイルがあれば残す', by(untracked)?.why === 'dirty' && await exists(`${untracked}/new.txt`), JSON.stringify(by(untracked)));
    t.ok('どこにも取り込まれていないコミットがあれば残す', by(unmerged)?.why === 'unmerged' && await exists(`${unmerged}/only-here.txt`) && await branchTip(realRepo, 'feat-unmerged') != null, JSON.stringify(by(unmerged)));
    t.ok('使っているものがあれば残す', by(busy)?.why === 'busy' && await exists(busy), JSON.stringify(by(busy)));
    t.ok('ファイルが 3 日以内に触られていれば残す', by(fresh)?.why === 'recent' && await exists(fresh), JSON.stringify(by(fresh)));
    t.ok('HEAD（reflog）が 3 日以内に触られていれば残す', by(reflogTouched)?.why === 'recent' && await exists(reflogTouched), JSON.stringify(by(reflogTouched)));
    t.ok('ロックされたものは触らない', by(locked)?.why === 'locked' && await exists(locked));
    t.ok('サブモジュールの本体（.git/modules/…）は触らない', by(module)?.why === 'submodule' && await exists(module));
    t.ok('本体の作業ツリーと、台帳にあるものは触らない', await exists(`${realRepo}/core/a.mjs`) && await exists(ledgered.path) && !out.some((r) => r.path === realRepo || r.path === slash(ledgered.path)));
    const log = await readLog(dataDir);
    t.ok('消したもの（理由・退避の ref）と、残した理由を worktrees.log に残す', log.some((e) => e.ev === 'stray-auto-removed' && e.path === clean && e.via === 'ancestor' && /^refs\/pleiad\/archive\//.test(e.archive))
      && log.some((e) => e.ev === 'stray-auto-removed' && e.path === squashed && e.via === 'pr' && e.pr === 7)
      && ['dirty', 'unmerged', 'busy', 'locked', 'submodule'].every((why) => log.some((e) => e.ev === 'stray-kept' && e.why === why)), JSON.stringify(log.map((e) => [e.ev, e.why])));

    // ---- 条件が揃えば消える（使っているものが無くなる・触られた時刻が古くなる）。残した理由は変わったときだけ記録する
    busyDirs.clear();
    const oldTime = new Date(Date.now() - 10 * DAY_MS);
    await fs.utimes(`${fresh}/core`, oldTime, oldTime);
    const before = (await readLog(dataDir)).length;
    out = await sweep();
    t.ok('使っているものが無くなる・触られた時刻が古くなれば消える', await gone(busy) && await gone(fresh) && await exists(reflogTouched), JSON.stringify(out));
    t.ok('同じ理由で残したものは、記録を重ねない', (await readLog(dataDir)).slice(before).every((e) => e.ev !== 'stray-kept' || !['dirty', 'unmerged', 'locked', 'submodule'].includes(e.why)));

    // ---- 24 時間に 1 回: 作業場所ごと・リポジトリごとに、そのたびには見ない
    const later = add(`${place}/later`, '-b', 'feat-later');
    // （仮想の時計はすでに 4 日進んでいるので、時刻では残せない。未追跡のファイルで残して、24 時間後の再点検で見直すかを確かめる）
    await fs.writeFile(`${later}/note.txt`, 'wip\n');
    out = await wts.sweepStrays();
    t.ok('点検から 24 時間たつまでは見ない（3 分おきの片付けに git を足さない）', await exists(later) && !out.some((r) => r.path === later), JSON.stringify(out));
    offset += DAY_MS + 60_000;
    out = await wts.sweepStrays();
    t.ok('24 時間たてばもう一度見る（未追跡のファイルがあるので残る）', await exists(later) && out.some((r) => r.path === later && r.why === 'dirty'), JSON.stringify(out));
    await fs.rm(`${later}/note.txt`);
    out = await wts.sweepStrays();
    t.ok('そのあと 24 時間たつまでは、条件が揃っても見ない', await exists(later) && !out.some((r) => r.path === later), JSON.stringify(out));
    offset += DAY_MS + 60_000;
    out = await wts.sweepStrays();
    t.ok('24 時間たって条件が揃っていれば消える（ブランチは残る）', await gone(later) && await branchTip(realRepo, 'feat-later') != null, JSON.stringify(out));

    // ---- 片付け本体（sweep）の経路でも走る。作業場所を絞った片付け（root）・触った作業場所だけの片付け（only）では走らない
    const viaSweep = add(`${place}/via-sweep`, '-b', 'feat-via-sweep');
    offset += 4 * DAY_MS;
    await wts.sweep({ only: () => false });
    await wts.sweep({ root: realRepo });
    t.ok('only・root を渡した片付けでは台帳の外を見ない', await exists(viaSweep));
    await wts.sweep();
    t.ok('全部の片付け（sweep）が台帳の外も片付ける', await gone(viaSweep), String(await exists(viaSweep)));

    const unreadable = add(`${place}/unreadable`, '--detach');
    await fs.appendFile(`${realRepo}/.git/info/exclude`, '\ndata/\n');
    await fs.mkdir(`${unreadable}/data`);
    await fs.writeFile(`${unreadable}/data/note.md`, 'memo');
    io.readdir = async (dir, options) => {
      if (slash(dir) === `${unreadable}/data`) throw Object.assign(new Error('denied'), { code: 'EACCES' });
      return fs.readdir(dir, options);
    };
    out = await sweep();
    t.ok('台帳外でも一覧が読めなければ退避と削除を見送る',
      by(unreadable)?.why === 'unknown' && await exists(`${unreadable}/data/note.md`), JSON.stringify(by(unreadable)));
  });
}
