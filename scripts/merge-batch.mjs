// node scripts/merge-batch.mjs [--queue | 番号...] [--dry-run]
// node scripts/merge-batch.mjs --resume 番号
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadRegistry } from '../tests/lib/runner-plan.mjs';
import { pick } from '../tests/lib/harness.mjs';
import { failedSuitesFromLog } from './comment-merge-group-failure.mjs';
import { github, monitor } from './merge-batch-queue.mjs';
import { batchNumbers, DEFAULT_INTERVAL_SECONDS, resolveRepo, retryRead } from './pr-wait.mjs';
import { removeWorktreeSafely } from './worktree-remove.mjs';

const LIMIT = 10;
const MAX_LINES = 1000; // 追加と削除の合計
const main = 'origin/main';
const command = (cwd, bin) => (...args) => execFileSync(bin, args, {
  cwd, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024,
}).trimEnd();

export function options(args) {
  const numbers = args.filter(a => /^[1-9]\d*$/.test(a)).map(Number);
  const queue = args.includes('--queue');
  const resume = args.includes('--resume');
  const dry = !args.length || args.includes('--dry-run');
  if (args.some(a => !['--queue', '--resume', '--dry-run'].includes(a) && !/^[1-9]\d*$/.test(a))
    || (queue && numbers.length) || (resume && (numbers.length !== 1 || dry))
    || (!dry && !queue && !numbers.length) || numbers.some(n => !Number.isSafeInteger(n)))
    throw Error('使い方: merge-batch.mjs [--queue | 番号... | --resume 番号] [--dry-run]');
  return { numbers: [...new Set(numbers)], auto: !numbers.length, dry, resume };
}

export function guard(api) {
  const open = api.openBatch();
  if (open) throw Error('まとめの PR が開いています #' + open.number + '（--resume ' + open.number + '）');
}

function exclusion(p, auto, entry) {
  if (p.state !== 'OPEN' || p.baseRefName !== 'main' || p.isDraft || p.isCrossRepository || p.headRefName.startsWith('batch/'))
    return '公開中の同じリポジトリの main 向け通常 PR ではありません';
  if (entry && entry.pullRequest.headRefOid !== p.headRefOid) return '先端が変わりました';
  if (!auto) return;
  if ((entry && entry.state !== 'QUEUED') || p.mergeQueueEntry?.state !== 'QUEUED') return '試験中または列の外';
  if (p.timelineItems.nodes.some(e => e.reason === 'failed_checks')) return '列の試験で過去に失敗';
  if (p.timelineItems.pageInfo.hasPreviousPage) return '除外履歴が多く全件を確認できません';
  if (p.additions + p.deletions > MAX_LINES) return '変更が ' + MAX_LINES + ' 行を超えます';
}

export function select(api, { numbers, auto }, log = console.log) {
  guard(api);
  const entries = new Map(api.queue().map(e => [e.pullRequest.number, e]));
  const order = auto ? [...entries.keys()] : [...numbers].sort((a, b) =>
    (entries.get(a)?.position ?? Infinity) - (entries.get(b)?.position ?? Infinity));
  const result = [];
  for (const n of order) {
    const p = api.read(n);
    let reason = exclusion(p, auto, entries.get(n));
    if (!reason && result.length >= LIMIT) reason = '上限 ' + LIMIT + ' 件';
    if (!reason) {
      const checks = api.checks(n);
      if (checks.pending || checks.failed?.length) reason = '必須検査が未通過';
    }
    if (reason) log('#' + n + ' 除外 ' + reason);
    else result.push(p);
  }
  return result;
}

function bases(git, head) {
  return git('merge-base', '--all', main, head).split(/\s+/);
}

export function ensureBase(git) {
  if (bases(git, 'HEAD').length === 1) return false;
  try {
    git('-c', 'rerere.enabled=false', 'merge', '--no-ff', '-m', '最新の main を取り込む', main);
  } catch (err) {
    if (git('ls-files', '-u')) git('merge', '--abort');
    throw err;
  }
  if (bases(git, 'HEAD').length !== 1) throw Error('分岐点が複数あります');
  return true;
}

export function integrate(git, p, log = console.log) {
  const head = p.headRefOid;
  const label = '#' + p.number;
  const common = bases(git, head);
  if (common.length > 1) log(label + ' 分岐点が複数あります ' + common.join(' '));
  const before = git('rev-parse', 'HEAD');
  try {
    git('-c', 'rerere.enabled=false', 'merge', '--no-ff', '-m',
      'Merge pull request ' + label + ' from ' + p.headRepositoryOwner.login + '/' + p.headRefName, head);
  } catch (err) {
    if (!git('ls-files', '-u')) throw err;
    git('merge', '--abort');
    log(label + ' 除外 競合');
    return false;
  }
  if (before === git('rev-parse', 'HEAD')) {
    log(label + ' 除外 取り込み済み');
    return false;
  }
  // マージ前後で比較し、分岐点が複数あっても試験対象を拾う。
  p.files = git('diff', '--no-renames', '--name-only', '-z', before, 'HEAD').split('\0').filter(Boolean);
  log(label + ' ' + p.title);
  return true;
}

export function plan(dir, prs) {
  const baseDir = path.join(dir, 'tests');
  const { entries, problems } = loadRegistry({ baseDir, unitDir: path.join(baseDir, 'unit') });
  if (problems.length) throw Error(problems.join('\n'));
  const owners = new Map();
  const changed = prs.map(p => ({ p, files: new Set(p.files) }));
  for (const { name, abs } of entries) {
    // import、readFile、path.join(root, 'web', '…') の静的な参照だけを拾う。
    const file = path.relative(dir, abs).split(path.sep).join('/');
    const source = readFileSync(abs, 'utf8').replace(/['"]\s*,\s*['"]/g, '/');
    const paths = [file];
    for (const [ref] of source.matchAll(/(?:[\w.-]+\/)+[\w.-]+\.[\w-]+/g)) {
      paths.push(ref.startsWith('.') ? path.posix.join(path.posix.dirname(file), ref) : ref);
    }
    const related = changed.filter(({ files }) => paths.some(f => files.has(f))
      || [...files].some(f => !f.includes('/') && source.includes(f))).map(({ p }) => p);
    if (related.length) owners.set(name, related);
  }
  const web = prs.filter(p => p.files.some(f => f.startsWith('web/') || /^tests\/browser\/.*\.test\.tsx?$/.test(f)));
  const names = [...owners.keys()];
  const suites = names.length ? pick(entries, names).map(e => e.name) : [];
  return { names, suites, owners, web };
}

function verify(dir, prs, { names, owners, web }) {
  function run(bin, args) {
    try {
      return execFileSync(bin, args, { cwd: dir, encoding: 'utf8', windowsHide: true,
        shell: process.platform === 'win32' && bin === 'npm', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      const output = [err.stdout, err.stderr].join('\n');
      console.error(output.slice(-4000));
      const failed = failedSuitesFromLog(output);
      for (const name of failed.length ? failed : [args.join(' ')]) {
        const related = owners.get(name) ?? (args.includes('test:web') ? web : prs);
        console.error(name, '関連候補', related.map(p => '#' + p.number).join(' '));
      }
      throw err;
    }
  }
  if (names.length || web.length) run('npm', ['ci', '--no-audit', '--no-fund']);
  if (names.length) run(process.execPath, ['tests/run.mjs', ...names]);
  if (web.length) run('npm', ['run', 'test:web']);
}

export function body(prs) {
  const issues = new Set(prs.flatMap(p => [...p.body.matchAll(/\bCloses\s+#(\d+)\b/gi)].map(m => m[1])));
  return ['次の変更をまとめて全統合試験にかけます。', '',
    ...prs.map(p => '- #' + p.number + ' ' + p.title), '',
    ...[...issues].map(n => 'Closes #' + n)].join('\n');
}

export function recheck(api, prs) {
  guard(api);
  for (const p of prs) {
    const current = api.read(p.number);
    if (current.state === 'MERGED' && current.baseRefName === 'main' && current.headRefOid === p.headRefOid) continue;
    const checks = api.checks(p.number);
    if (exclusion(current, false) || current.headRefOid !== p.headRefOid || checks.pending || checks.failed?.length)
      throw Error('#' + p.number + ' の先端または検査結果が変わりました。選び直してください');
  }
}

export async function prepare(api, args, git, gh, repo, makeGit = dir => command(dir, 'git')) {
  const selected = select(api, args);
  if (!selected.length) return console.log('対象なし。試験なし');
  git('fetch', '--no-tags', 'origin', 'main', ...selected.map(p => 'refs/pull/' + p.number + '/head'));
  const dir = path.join(tmpdir(), 'merge-batch-' + randomUUID());
  git('worktree', 'add', '--detach', dir, main);
  const local = makeGit(dir);
  try {
    const prs = selected.filter(p => {
      const current = api.read(p.number);
      const reason = current.headRefOid !== p.headRefOid ? '先端が変わりました'
        : exclusion(current, args.auto);
      if (reason) {
        console.log('#' + p.number + ' 除外 ' + reason);
        return false;
      }
      return integrate(local, p);
    });
    if (!prs.length) return console.log('競合などで対象なし。試験なし');
    console.log('取り込み順', prs.map(p => '#' + p.number).join(' → '), '（取り込み対象の競合なし）');
    let branch;
    let pushed;
    for (;;) {
      const tests = plan(dir, prs);
      console.log('試験', [...tests.suites, ...(tests.web.length ? ['test:web'] : [])].join(', ') || 'なし');
      if (args.dry) return;
      if (prs.length < 2) throw Error('まとめるには 2 件以上必要です');
      verify(dir, prs, tests);
      if (local('status', '--porcelain')) throw Error('試験後に変更が残っています');
      recheck(api, prs);
      local('fetch', '--no-tags', 'origin', 'main');
      if (ensureBase(local)) continue;
      const head = local('rev-parse', 'HEAD');
      branch ??= 'batch/' + prs.map(p => p.number).join('-') + '-' + randomUUID();
      const ref = 'refs/heads/' + branch;
      local('push', '--force-with-lease=' + ref + ':' + (pushed ?? ''), 'origin', head + ':' + ref);
      pushed = head;
      recheck(api, prs);
      local('fetch', '--no-tags', 'origin', 'main');
      if (ensureBase(local)) continue;
      const url = gh('pr', 'create', '-R', repo, '--base', 'main', '--head', branch,
        '--title', prs.length + ' 件の変更をまとめて取り込む', '--body', body(prs));
      console.log(url);
      const batch = api.read(Number(new URL(url).pathname.split('/').at(-1)));
      if (batch.headRefOid !== head) throw Error('まとめの先端が変わりました');
      return batch;
    }
  } finally {
    const removed = await removeWorktreeSafely(dir);
    if (!removed.ok) throw Error(removed.error);
  }
}

async function finish(api, git, batch, resume) {
  const branch = batch.headRefName;
  const numbers = batchNumbers(branch);
  if (!numbers.length || batch.isCrossRepository || batch.baseRefName !== 'main') throw Error('対象外のまとめです');
  console.log('再開: node scripts/merge-batch.mjs --resume ' + batch.number);
  // 検査待ち・再開中にも元の PR が更新され得る。再登録の直前も照合する。
  const verified = new Map();
  const checked = {
    ...api,
    includesHead: p => verified.get(p.number) === p.headRefOid,
    beforeEnqueue() {
      git('fetch', '--no-tags', 'origin', 'refs/pull/' + batch.number + '/head');
      if (git('rev-parse', 'FETCH_HEAD') !== batch.headRefOid) throw Error('まとめの先端が変わりました');
      const refs = git('ls-remote', 'origin', ...numbers.map(n => 'refs/pull/' + n + '/head'));
      const heads = new Map(refs.split('\n').map(line => line.split(/\s+/).reverse()));
      for (const n of numbers) {
        const head = heads.get('refs/pull/' + n + '/head');
        if (!head || git('merge-base', head, batch.headRefOid) !== head) throw Error('#' + n + ' の先端を確認できません');
        verified.set(n, head);
      }
    },
  };
  await monitor(checked, batch, numbers, { resume });
  git('fetch', '--no-tags', 'origin', 'main');
  git('merge-base', '--is-ancestor', batch.headRefOid, main);
  const missing = [];
  for (const number of numbers) {
    const p = api.read(number);
    console.log('#' + number, p.state);
    if (p.state !== 'MERGED') missing.push(number);
  }
  const ref = 'refs/heads/' + branch;
  if (git('ls-remote', 'origin', ref)) git('push', '--force-with-lease=' + ref + ':' + batch.headRefOid, 'origin', ':' + ref);
  if (missing.length) throw Error('取り込み未確認 ' + missing.join(', '));
}

async function run() {
  const args = options(process.argv.slice(2));
  const repo = await resolveRepo();
  const git = command(process.cwd(), 'git');
  const gh = command(process.cwd(), 'gh');
  const api = github(repo, gh);
  const batch = args.resume ? await retryRead(() => api.read(args.numbers[0]), DEFAULT_INTERVAL_SECONDS * 1000)
    : await prepare(api, args, git, gh, repo);
  if (batch) await finish(api, git, batch, args.resume);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  run().catch(err => { console.error(err.message); process.exitCode = 1; });
}
