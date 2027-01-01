// main から手動で出す先行版: 版の番号・原稿・ビルドの印付け・公開の可否と、リリースノート断片の形と集約
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  betaNotes, betaVersion, commitDateJst, latestPublishedVersion, latestReleaseVersion, planBeta, priorBetaChain, publishGuard, shippingChanges, stampBeta,
} from '../../scripts/release-version.mjs';
import { betaBaseAfterStable, betaBaseText, readBetaBase } from '../../scripts/release-files.mjs';
import { aggregateNotes, isDependencyOnlyChange, isShippingPath, validateFragment, validateNewFragment } from '../../scripts/release-notes-fragments.mjs';

export const name = 'release-version';
export const title = '先行版: 版は起点からの commit 数で決まり、ビルドの作業ツリーだけに印を付け（commit しない）、新しい版が出ていれば公開しない';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CLI = path.join(ROOT, 'scripts', 'release-version.mjs');
const throws = (fn) => { try { fn(); return null; } catch (e) { return e; } };
const visible = (extra = {}) => JSON.stringify({ section: '通話とチャット', items: ['通話を始められます。'], ...extra });
const titled = (extra = {}) => JSON.stringify({ title: '音声入力を止めた後のカーソル位置を修正', section: '不具合の修正', items: ['カーソル位置を直しました。'], ...extra });
const internal = () => JSON.stringify({ visible: false });

const lockText = (v) => `{\n  "name": "pleiad",\n  "version": "${v}",\n  "lockfileVersion": 3,\n  "packages": {\n    "": {\n      "name": "pleiad",\n      "version": "${v}"\n    }\n  }\n}\n`;
const pkgText = (v) => `{\n  "name": "pleiad",\n  "version": "${v}"\n}\n`;

function git(cwd, ...args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}
const put = (dir, file, text) => { fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), text); };
const commit = (dir, message, date = '2026-12-14T10:00:00+0900') => {
  git(dir, 'add', '-A');
  const r = spawnSync('git', ['commit', '-q', '-m', message], { cwd: dir, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } });
  if (r.status !== 0) throw new Error(r.stderr);
  return git(dir, 'rev-parse', 'HEAD');
};

// 版の仕組みが読むファイルだけを持つ一時リポジトリ。起点は v0.49.1-beta.48（最初の commit）
function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'release-version-'));
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.email', 'a@example.com');
  git(dir, 'config', 'user.name', 'a');
  git(dir, 'config', 'core.autocrlf', 'false');
  for (const file of ['scripts/release-info.mjs', 'web/versions.mjs', 'desktop/release-channel.cjs', 'desktop/mac-feeds.cjs']) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.copyFileSync(path.join(ROOT, file), path.join(dir, file)); // 製品のコードを読む検査（source-read-guard）に掛からない複写
  }
  put(dir, 'package.json', pkgText('0.49.1-beta.48'));
  put(dir, 'package-lock.json', lockText('0.49.1-beta.48'));
  put(dir, 'scripts/release-beta-base.json', betaBaseText({ base: '0.49.1', anchor: 'v0.49.1-beta.48', number: 48 }));
  const old = { version: '0.49.1-beta.48', date: '2026-12-13', title: '前の版を変えた', sections: [{ title: '前の版', items: ['前の変更です。'] }] };
  put(dir, 'releases/0.49.1-beta.48.json', JSON.stringify(old, null, 2) + '\n');
  put(dir, 'releases/unreleased/old-one.json', visible({ section: '古い節', items: ['前の版に入った変更です。'] }));
  put(dir, 'web/release-info.json', JSON.stringify({ version: '0.49.1-beta.48', releases: [old] }, null, 2) + '\n');
  put(dir, 'web/release-info-full.json', JSON.stringify({ version: '0.49.1-beta.48', releases: [old] }, null, 2) + '\n');
  put(dir, 'core/a.mjs', 'export const a = 1;\n');
  const first = commit(dir, 'base');
  git(dir, 'tag', 'v0.49.1-beta.48');
  return { dir, first };
}

export default async function (t) {
  // ---- 版の番号 ----
  t.ok('最新のタグは semver で選ぶ（beta.9 < beta.10。alpha-v は混ぜない）', latestReleaseVersion(['v0.1.0-beta.9', 'v0.1.0-beta.10', 'alpha-v0.1.1-alpha.3', 'v0.0.9']) === '0.1.0-beta.10');
  t.ok('正式版と β が並ぶときは semver の新しいほうを選ぶ。α だけなら null', latestReleaseVersion(['v0.2.0-beta.3', 'v0.2.0']) === '0.2.0' && latestReleaseVersion(['alpha-v1.0.1-alpha.1']) === null);
  t.ok('版 = base-beta.(起点の番号 + 進んだ commit 数)', betaVersion({ base: '0.49.1', number: 48 }, 1) === '0.49.1-beta.49' && betaVersion({ base: '0.50.0', number: 0 }, 7) === '0.50.0-beta.7');
  t.ok('進んだ commit が 0 以下・小数なら版を作らない', [0, -1, 1.5, NaN].every((n) => throws(() => betaVersion({ base: '1.0.0', number: 0 }, n)) !== null));
  const previous = { anchor: 'v0.49.4', number: 5 };
  t.ok('正式版の次は X.Y.(Z+1) で main 上の起点を保つ', betaBaseText(betaBaseAfterStable('0.50.3', previous)) === betaBaseText({ base: '0.50.4', ...previous }) && throws(() => betaBaseAfterStable('0.50.3-beta.1', previous)) !== null);
  const stable = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
  const repoBase = readBetaBase(ROOT);
  if (!stable.includes('-')) t.ok('先行版の番号は正式版の次', repoBase.base === betaBaseAfterStable(stable, repoBase).base, JSON.stringify(repoBase));

  // ---- 出荷物の範囲 ----
  t.ok('出荷物: core・web・desktop・mobile・relay・bin・packages・skills・配布の設定は対象', ['core/a.mjs', 'web/a.mjs', 'desktop/a.cjs', 'mobile/a.ts', 'relay/a.mjs', 'bin/pleiad.mjs', 'packages/design-tokens/tokens.json', 'skills/visualize/SKILL.md', 'electron-builder.yml', 'package.json'].every(isShippingPath));
  t.ok('出荷物ではない: docs・tests・.github・scripts・site・開発の手順だけ', ['docs/a.md', 'tests/a.mjs', '.github/workflows/test.yml', 'scripts/release-bump.mjs', 'scripts/release-beta-base.json', 'site/a.js', 'AGENTS.md', 'releases/unreleased/x.json'].every((f) => !isShippingPath(f)));
  t.ok('shippingChanges は出荷物だけ残す', shippingChanges(['docs/a.md', 'core/a.mjs', 'tests/x.mjs', 'web/x.mjs']).join() === 'core/a.mjs,web/x.mjs');
  {
    const pkg = (extra = {}) => JSON.stringify({ name: 'x', version: '1.0.0', bin: { x: 'bin/x.mjs' }, scripts: { test: 'a' }, dependencies: { a: '1.0.0' }, ...extra });
    const reader = (before, after) => (file, side) => (side === 'base' ? before : after)[file] ?? null;
    const depsOnly = reader({ 'mobile/package.json': pkg() }, { 'mobile/package.json': pkg({ dependencies: { a: '1.0.1' }, devDependencies: { b: '2.0.0' }, overrides: { c: '3.0.0' } }) });
    t.ok('依存の欄だけ: package.json の依存の欄と package-lock.json だけの変更は免除する',
      isDependencyOnlyChange(['mobile/package.json', 'mobile/package-lock.json'], depsOnly)
        && isDependencyOnlyChange(['relay/package-lock.json'], () => null));
    t.ok('依存の欄だけではない: bin を変える package.json は免除しない',
      !isDependencyOnlyChange(['package.json'], reader({ 'package.json': pkg() }, { 'package.json': pkg({ bin: { x: 'bin/y.mjs' } }) })));
    t.ok('依存の欄だけではない: 依存と scripts を一緒に変える package.json は免除しない',
      !isDependencyOnlyChange(['package.json'], reader({ 'package.json': pkg() }, { 'package.json': pkg({ dependencies: { a: '1.0.1' }, scripts: { test: 'b' } }) })));
    t.ok('依存の欄だけではない: version・main・build を変える package.json は免除しない',
      ['version', 'main', 'build'].every((k) => !isDependencyOnlyChange(['package.json'], reader({ 'package.json': pkg() }, { 'package.json': pkg({ [k]: k === 'version' ? '2.0.0' : 'z' }) }))));
    t.ok('依存の欄だけではない: 読めない・壊れた JSON・追加と削除は免除しない',
      !isDependencyOnlyChange(['package.json'], reader({ 'package.json': pkg() }, { 'package.json': '{ broken' }))
        && !isDependencyOnlyChange(['package.json'], reader({ 'package.json': '{ broken' }, { 'package.json': pkg() }))
        && !isDependencyOnlyChange(['package.json'], reader({}, { 'package.json': pkg() }))
        && !isDependencyOnlyChange(['package.json'], reader({ 'package.json': pkg() }, {}))
        && !isDependencyOnlyChange(['package.json'], reader({ 'package.json': '[]' }, { 'package.json': '[]' })));
    t.ok('依存の欄だけではない: コード・文書・ほかの JSON が混ざるときと空の差分',
      !isDependencyOnlyChange(['mobile/package.json', 'mobile/src/index.ts'], depsOnly)
        && !isDependencyOnlyChange(['mobile/package.json', 'docs/a.md'], depsOnly)
        && !isDependencyOnlyChange(['mobile/package.json', 'mobile/config.json'], depsOnly)
        && !isDependencyOnlyChange([], depsOnly));
  }

  // ---- 一時リポジトリ: plan と stamp ----
  const { dir, first } = makeRepo();
  try {
    // 出荷物が変わらない push は出さない
    put(dir, 'docs/a.md', 'doc\n');
    const docs = commit(dir, 'docs');
    const noShip = planBeta({ root: dir, sha: docs, before: first });
    t.ok('plan: 出荷物が変わらない push（docs）は先行版にしない', noShip.release === false && /出荷物/.test(noShip.reason), JSON.stringify(noShip));
    t.ok('plan: 起点そのものは先行版にしない', planBeta({ root: dir, sha: first, before: null }).release === false);

    // 出荷物 + 断片: 起点から 2 commit 目なので 48 + 2
    put(dir, 'core/a.mjs', 'export const a = 2;\n');
    put(dir, 'releases/unreleased/new-pr.json', visible());
    put(dir, 'releases/unreleased/hidden-pr.json', internal());
    const ship = commit(dir, 'feature', '2026-12-14T23:30:00+0000'); // UTC の 23:30 = JST では翌日
    const plan = planBeta({ root: dir, sha: ship, before: docs });
    t.ok('plan: 出荷物が変わる push は、起点から数えた版（48 + 2）で先行版にする', plan.release === true && plan.version === '0.49.1-beta.50' && plan.tag === 'v0.49.1-beta.50' && plan.since === 'v0.49.1-beta.48', JSON.stringify(plan));
    t.ok('plan: before が無い・全部 0（新しい branch・強制 push）ときは、前のタグからの差で出荷物を見る', planBeta({ root: dir, sha: ship, before: '0'.repeat(40) }).release === true && planBeta({ root: dir, sha: ship, before: null }).release === true && planBeta({ root: dir, sha: docs, before: null }).release === false);
    put(dir, 'tests/b.mjs', '// test');
    const prCommit = commit(dir, 'tests only');
    const next = { root: dir, sha: prCommit, before: ship };
    const published = new Set([plan.since]);
    const pending = planBeta({ ...next, published });
    t.ok('plan: 保留中の出荷変更を試験だけの push が置き換えても次の版に含める', pending.release && pending.version === '0.49.1-beta.51' && pending.since === plan.since);
    git(dir, 'tag', plan.tag, ship);
    const retry = planBeta({ ...next, published });
    t.ok('plan: タグ作成後に公開が失敗しても、次の試験だけの push で前の公開から拾う', retry.release && retry.since === plan.since);
    published.add(plan.tag);
    t.ok('plan: 公開済みと同じ commit を選び直しても出さない', !planBeta({ root: dir, sha: ship, published }).release);
    const done = planBeta({ ...next, published });
    t.ok('plan: 公開が完了していれば試験だけの後続は出さない', !done.release && done.since === plan.tag);
    git(dir, 'tag', '-d', plan.tag);
    t.ok('plan: git の履歴だけで決まる（何度呼んでも同じ）', JSON.stringify(planBeta({ root: dir, sha: ship, before: docs })) === JSON.stringify(plan));

    // 版の commit だけの push（正式版・手で打った β）は、その版のタグの run に任せる
    put(dir, 'package.json', pkgText('0.49.1-beta.49'));
    put(dir, 'package-lock.json', lockText('0.49.1-beta.49'));
    const bumpOnly = commit(dir, 'bump');
    const versionOnly = planBeta({ root: dir, sha: bumpOnly, before: prCommit });
    t.ok('plan: 版の commit だけの push は先行版にしない', versionOnly.release === false && /版の commit/.test(versionOnly.reason), JSON.stringify(versionOnly));
    git(dir, 'reset', '-q', '--hard', prCommit);

    // 最新のタグ以下になる形は止める
    git(dir, 'tag', 'v0.49.1-beta.60', docs);
    const stale = throws(() => planBeta({ root: dir, sha: ship, before: docs }));
    t.ok('plan: 版が最新のタグ以下になるときは例外（番号は減らない・重ならない）', stale !== null && /以下/.test(stale.message), String(stale?.message));
    git(dir, 'tag', '-d', 'v0.49.1-beta.60');
    const noAnchor = throws(() => planBeta({ root: dir, sha: ship, before: docs, ...{} }) && (git(dir, 'tag', '-d', 'v0.49.1-beta.48'), planBeta({ root: dir, sha: ship, before: docs })));
    t.ok('plan: 起点のタグが無いときは例外', noAnchor !== null && /起点のタグ/.test(noAnchor.message), String(noAnchor?.message));
    git(dir, 'tag', 'v0.49.1-beta.48', first);

    // ---- 原稿 ----
    t.ok('原稿の日付は sha の commit 日（JST）。UTC の 23:30 は翌日', commitDateJst(dir, ship) === '2026-12-15', commitDateJst(dir, ship));
    git(dir, 'checkout', '-q', ship);
    const before = git(dir, 'status', '--porcelain', '--untracked-files=all');
    const stamped = stampBeta({ root: dir, tag: plan.tag, sha: ship, since: plan.since });
    t.ok('stamp: 前の版より後に足した断片だけで原稿を作る（前の版に入っていた断片は入れない・見えない断片は出さない）',
      stamped.notes.title === '通話とチャット' && stamped.notes.date === '2026-12-15' && stamped.notes.version === '0.49.1-beta.50'
      && JSON.stringify(stamped.notes.sections) === JSON.stringify([{ title: '通話とチャット', items: ['通話を始められます。'] }]), JSON.stringify(stamped.notes));
    t.ok('betaNotes: title の無い断片と古い section 名でも公開を止めない', betaNotes({ root: dir, version: '0.49.1-beta.50', since: plan.since, sha: ship }).title === '通話とチャット');
    t.ok('stamp: ローカルのタグを sha に作る', git(dir, 'rev-parse', `refs/tags/${plan.tag}^{commit}`) === ship);
    const readJson = (f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    t.ok('stamp: package.json・package-lock.json（2 か所）・release-info*.json の版がタグの版になる',
      readJson('package.json').version === '0.49.1-beta.50' && readJson('package-lock.json').version === '0.49.1-beta.50' && readJson('package-lock.json').packages[''].version === '0.49.1-beta.50'
      && readJson('web/release-info.json').version === '0.49.1-beta.50' && readJson('web/release-info.json').releases[0].version === '0.49.1-beta.50'
      && readJson('web/release-info-full.json').releases.map((r) => r.version).join() === '0.49.1-beta.50,0.49.1-beta.48');
    t.ok('stamp: 既存の検査（clean な作業ツリー・release-info.json に差分なし・HEAD = タグ）が変わらず通る',
      git(dir, 'status', '--porcelain', '--untracked-files=no') === '' && spawnSync('git', ['diff', '--exit-code', '--', 'web/release-info.json'], { cwd: dir }).status === 0
      && git(dir, 'rev-parse', 'HEAD') === git(dir, 'rev-parse', `${plan.tag}^{commit}`) && before === '');
    const untracked = git(dir, 'status', '--porcelain', '--untracked-files=all').split('\n').filter((l) => !l.startsWith('?? temporary/')); // temporary/ は release-info.mjs の作業出力
    t.ok('stamp: 原稿 releases/<版>.json は未追跡のファイルとして置く（commit に入れない）', untracked.join() === '?? releases/0.49.1-beta.50.json', untracked.join());
    const again = throws(() => stampBeta({ root: dir, tag: plan.tag, sha: ship, since: plan.since }));
    t.ok('stamp: もう一度流しても同じ（job をやり直しても壊れない）', again === null && readJson('package.json').version === '0.49.1-beta.50');
    t.ok('stamp: checkout が sha でない・タグが別の commit を指す・β でないタグは止める',
      throws(() => stampBeta({ root: dir, tag: plan.tag, sha: docs, since: '' }))?.message.includes('checkout') === true
      && throws(() => stampBeta({ root: dir, tag: 'v0.49.1-beta.51', sha: ship.replace(/^./, (c) => (c === 'a' ? 'b' : 'a')), since: '' })) !== null
      && throws(() => stampBeta({ root: dir, tag: 'v0.49.2', sha: ship, since: '' })) !== null);
    git(dir, 'tag', 'v0.49.1-beta.59', docs);
    t.ok('stamp: 同じタグが別の commit を指していれば止める', /指している/.test(String(throws(() => stampBeta({ root: dir, tag: 'v0.49.1-beta.59', sha: ship, since: '' }))?.message)));

    // CLI（plan）が出力と GITHUB_OUTPUT を書く
    git(dir, 'tag', '-d', 'v0.49.1-beta.59');
    git(dir, 'tag', '-d', plan.tag); // stamp が作った印付けのタグ
    const outFile = path.join(dir, '..', `out-${path.basename(dir)}.txt`);
    const cli = spawnSync(process.execPath, [CLI, 'plan', '--root', dir, '--sha', ship, '--before', docs], { encoding: 'utf8', env: { ...process.env, GITHUB_OUTPUT: outFile } });
    const outText = fs.existsSync(outFile) ? fs.readFileSync(outFile, 'utf8') : '';
    t.ok('CLI plan: release・tag・version・since を GITHUB_OUTPUT に書く', cli.status === 0 && /release=true/.test(outText) && /tag=v0\.49\.1-beta\.50/.test(outText) && /version=0\.49\.1-beta\.50/.test(outText) && /since=v0\.49\.1-beta\.48/.test(outText), `${cli.stdout}${cli.stderr}${outText}`);
    fs.rmSync(outFile, { force: true });
    t.ok('CLI: 知らないサブコマンド・値の無いオプションは 2、失敗は 1', spawnSync(process.execPath, [CLI, 'nope']).status === 2 && spawnSync(process.execPath, [CLI, 'plan', '--sha']).status === 2 && spawnSync(process.execPath, [CLI, 'plan', '--root', dir, '--sha', 'x']).status === 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // ---- 更新履歴: 途中の先行版（原稿が commit に無い版）も、タグと履歴だけから組んで載せる ----
  {
    const { dir: hdir, first: hfirst } = makeRepo();
    try {
      const feature = (n, name, text, date) => { put(hdir, 'core/a.mjs', `export const a = ${n};\n`); put(hdir, `releases/unreleased/${name}.json`, text); return commit(hdir, `feature ${n}`, date); };
      const c1 = feature(2, 'one', visible({ section: '節A', items: ['Aです。'] }), '2026-12-14T10:00:00+0900');                // beta.49
      git(hdir, 'tag', 'v0.49.1-beta.49', c1);
      put(hdir, 'releases/unreleased/bad.json', JSON.stringify({ section: '壊れた断片' })); // 形が正しくない断片は、途中の版では読み飛ばす
      const c2 = feature(3, 'two', internal(), '2026-12-15T09:00:00+0900');                                                      // beta.50（見える変更なし）
      git(hdir, 'tag', 'v0.49.1-beta.50', c2);
      put(hdir, 'releases/0.49.1-beta.51.json', JSON.stringify({ version: '0.49.1-beta.51', date: '2026-12-15', title: '手で書いた見出し', sections: [{ title: '手書き', items: ['手で書いた原稿です。'] }] }, null, 2) + '\n');
      const c3 = feature(4, 'three', visible({ section: '節B', items: ['Bです。'] }), '2026-12-15T10:00:00+0900');               // beta.51（原稿は commit にある）
      git(hdir, 'tag', 'v0.49.1-beta.51', c3);
      git(hdir, 'tag', 'v0.49.1-beta.9', hfirst);  // 起点（beta.48）以前の版は履歴の対象にしない
      git(hdir, 'tag', 'alpha-v0.49.2-alpha.1', c3); // α は数えない
      const c4 = feature(5, 'four', visible({ section: '節C', items: ['Cです。'] }), '2026-12-16T10:00:00+0900');               // beta.52（今回）
      const plan = planBeta({ root: hdir, sha: c4, before: c3 });
      t.ok('履歴: 今回の版は 52・前のタグは beta.51', plan.release === true && plan.version === '0.49.1-beta.52' && plan.since === 'v0.49.1-beta.51', JSON.stringify(plan));
      const chain = priorBetaChain(hdir, c4, plan.version);
      t.ok('履歴: 起点より後で sha に含まれる公開済みの β を昇順に並べ、前のタグを付ける（現在の版・起点以前・α は入らない）',
        JSON.stringify(chain) === JSON.stringify([
          { tag: 'v0.49.1-beta.49', version: '0.49.1-beta.49', since: 'v0.49.1-beta.48' },
          { tag: 'v0.49.1-beta.50', version: '0.49.1-beta.50', since: 'v0.49.1-beta.49' },
          { tag: 'v0.49.1-beta.51', version: '0.49.1-beta.51', since: 'v0.49.1-beta.50' },
        ]), JSON.stringify(chain));
      t.ok('履歴: sha に含まれないタグ（枝の先）は入らない', priorBetaChain(hdir, c2, '0.49.1-beta.51').map((e) => e.version).join() === '0.49.1-beta.49,0.49.1-beta.50' && priorBetaChain(hdir, hfirst, '0.49.1-beta.49').length === 0);
      git(hdir, 'checkout', '-q', c4);
      const stamped = stampBeta({ root: hdir, tag: plan.tag, sha: c4, since: plan.since });
      const full = JSON.parse(fs.readFileSync(path.join(hdir, 'web/release-info-full.json'), 'utf8'));
      const startup = JSON.parse(fs.readFileSync(path.join(hdir, 'web/release-info.json'), 'utf8'));
      const versions = full.releases.map((r) => r.version).join();
      t.ok('履歴: 更新履歴は今回の版を先頭に、途中の先行版も新しい順に並ぶ（今までと同じ形・順）', versions === '0.49.1-beta.52,0.49.1-beta.51,0.49.1-beta.50,0.49.1-beta.49,0.49.1-beta.48' && startup.releases.map((r) => r.version).join() === versions && full.version === '0.49.1-beta.52', versions);
      const byVersion = (v) => full.releases.find((r) => r.version === v);
      t.ok('履歴: 今回の版の原稿は前のタグ（beta.51）より後の断片だけ', stamped.notes.title === '節C' && JSON.stringify(byVersion('0.49.1-beta.52').sections) === JSON.stringify([{ title: '節C', items: ['Cです。'] }]));
      t.ok('履歴: 途中の版の原稿は、前のタグからそのタグまでに足された断片で作り、日付はそのタグの commit 日（JST）', JSON.stringify(byVersion('0.49.1-beta.49')) === JSON.stringify({ version: '0.49.1-beta.49', date: '2026-12-14', title: '節A', sections: [{ title: '節A', items: ['Aです。'] }] }), JSON.stringify(byVersion('0.49.1-beta.49')));
      t.ok('履歴: 見える断片が無い途中の版は「内部の改善」。壊れた断片は読み飛ばして止まらない', byVersion('0.49.1-beta.50').title === '内部の改善' && byVersion('0.49.1-beta.50').date === '2026-12-15');
      t.ok('履歴: commit に原稿がある版（手で打った旧形式）は、その原稿のまま上書きしない', byVersion('0.49.1-beta.51').title === '手で書いた見出し' && git(hdir, 'status', '--porcelain', '--untracked-files=no') === '');
      const untracked = git(hdir, 'status', '--porcelain', '--untracked-files=all').split('\n').filter((l) => !l.startsWith('?? temporary/')).sort();
      t.ok('履歴: 途中の版の原稿も未追跡のファイルで、commit は増えない', untracked.join() === '?? releases/0.49.1-beta.49.json,?? releases/0.49.1-beta.50.json,?? releases/0.49.1-beta.52.json', untracked.join());
      const firstFull = fs.readFileSync(path.join(hdir, 'web/release-info-full.json'), 'utf8');
      stampBeta({ root: hdir, tag: plan.tag, sha: c4, since: plan.since });
      t.ok('履歴: もう一度流しても同じ（どの job でも同じ結果）', fs.readFileSync(path.join(hdir, 'web/release-info-full.json'), 'utf8') === firstFull);
    } finally {
      fs.rmSync(hdir, { recursive: true, force: true });
    }
  }

  // ---- 公開の可否（gh を差し替える） ----
  const calls = [];
  const fakeGh = ({ releases = [], refs = [], failPost = false } = {}) => (args) => {
    calls.push(args);
    const a = args.join(' ');
    if (a.startsWith('api repos/o/r/releases?per_page=100')) return { ok: true, out: JSON.stringify(releases), err: '' };
    if (a.startsWith('api repos/o/r/git/matching-refs/tags/')) return { ok: true, out: JSON.stringify(refs), err: '' };
    if (a.startsWith('api -X DELETE') || (a.startsWith('api -X POST') && !failPost)) return { ok: true, out: '{}', err: '' };
    return { ok: false, out: '', err: 'unexpected' };
  };
  const sha = 'a'.repeat(40);
  const guard = (opts, tag = 'v0.49.1-beta.50') => { calls.length = 0; return publishGuard({ tag, sha, repo: 'o/r', gh: fakeGh(opts) }); };
  const rel = (tag, draft = false, id = 1) => ({ tag_name: tag, draft, id });
  t.ok('guard: 公開済みの最新が小さければ公開する。タグが無ければ GitHub に作る', (() => {
    const r = guard({ releases: [rel('v0.49.1-beta.48')] });
    return r.skip === false && calls.some((c) => c.join(' ') === `api -X POST repos/o/r/git/refs -f ref=refs/tags/v0.49.1-beta.50 -f sha=${sha}`);
  })());
  t.ok('guard: 同じ版・より新しい版が公開済みなら公開しない（タグも作らない）', [guard({ releases: [rel('v0.49.1-beta.50')] }), guard({ releases: [rel('v0.49.1-beta.52'), rel('v0.49.1-beta.48')] })].every((r) => r.skip === true) && !calls.some((c) => c.includes('POST')));
  t.ok('guard: draft は公開済みに数えない。同じタグの draft は id で消して作り直す', (() => {
    const r = guard({ releases: [rel('v0.49.1-beta.55', true, 9), rel('v0.49.1-beta.50', true, 7), rel('v0.49.1-beta.48', false, 3)] });
    return r.skip === false && calls.some((c) => c.join(' ') === 'api -X DELETE repos/o/r/releases/7') && !calls.some((c) => c.join(' ') === 'api -X DELETE repos/o/r/releases/9');
  })());
  t.ok('guard: α は公開済みの比べに入れない', guard({ releases: [rel('alpha-v0.50.0-alpha.3')] }).skip === false);
  t.ok('guard: GitHub のタグが同じ commit なら作らずに進む。別の commit・別の種類なら止める', (() => {
    const same = guard({ refs: [{ ref: 'refs/tags/v0.49.1-beta.50', object: { type: 'commit', sha } }] });
    const prefix = guard({ refs: [{ ref: 'refs/tags/v0.49.1-beta.500', object: { type: 'commit', sha: 'b'.repeat(40) } }] }); // 前方一致の別のタグは無視する
    const other = throws(() => guard({ refs: [{ ref: 'refs/tags/v0.49.1-beta.50', object: { type: 'commit', sha: 'b'.repeat(40) } }] }));
    const annotated = throws(() => guard({ refs: [{ ref: 'refs/tags/v0.49.1-beta.50', object: { type: 'tag', sha } }] }));
    return same.skip === false && !calls.some((c) => c.includes('POST')) && prefix.skip === false && other !== null && annotated !== null;
  })());
  t.ok('guard: gh が失敗したら公開しない（例外）。形の違うタグも止める', throws(() => guard({ failPost: true })) !== null && throws(() => guard({}, 'alpha-v0.49.1-alpha.1')) !== null && throws(() => guard({}, 'latest')) !== null);
  t.ok('guard: タグの作成だけ ghTag（App のトークン）で行う。ほかの呼び出しは gh（GITHUB_TOKEN）', (() => {
    const tagCalls = [];
    calls.length = 0;
    const r = publishGuard({ tag: 'v0.49.1-beta.50', sha, repo: 'o/r', gh: fakeGh({ releases: [rel('v0.49.1-beta.50', true, 7)] }), ghTag: (args) => { tagCalls.push(args.join(' ')); return { ok: true, out: '{}', err: '' }; } });
    return r.skip === false && tagCalls.join('|') === `api -X POST repos/o/r/git/refs -f ref=refs/tags/v0.49.1-beta.50 -f sha=${sha}` && !calls.some((c) => c.includes('POST')) && calls.some((c) => c.join(' ') === 'api -X DELETE repos/o/r/releases/7');
  })());
  t.ok('guard: ghTag が失敗したら（App のトークンが無い・権限が無い）公開しない（例外にタグ名と理由を出す）', (() => {
    const e = throws(() => publishGuard({ tag: 'v0.49.1-beta.50', sha, repo: 'o/r', gh: fakeGh({}), ghTag: () => ({ ok: false, out: '', err: 'Resource not accessible' }) }));
    return e !== null && e.message.includes('v0.49.1-beta.50') && e.message.includes('Resource not accessible');
  })());
  t.ok('latestPublishedVersion: draft を除いて最新を選ぶ', latestPublishedVersion([rel('v0.49.1-beta.9'), rel('v0.49.1-beta.10'), rel('v0.49.1-beta.11', true)]) === '0.49.1-beta.10' && latestPublishedVersion([]) === null);

  // ---- 断片の形 ----
  t.ok('断片: 見える変更は section と 1〜2 行の items で通る。title は公開側では任意', validateFragment('a-pr.json', visible()).length === 0 && validateFragment('a-pr.json', visible({ items: ['1 行目', '2 行目'] })).length === 0 && validateFragment('a-pr.json', titled()).length === 0);
  t.ok('断片: 見えない変更は visible:false だけで通る', validateFragment('a-pr.json', internal()).length === 0);
  const bad = [
    ['visible false に余計な項目', JSON.stringify({ visible: false, section: 'x' })],
    ['items が無い', JSON.stringify({ section: 'x' })],
    ['items が 3 行', visible({ items: ['a', 'b', 'c'] })],
    ['items が空', visible({ items: [] })],
    ['items に改行', visible({ items: ['a\nb'] })],
    ['section に改行', visible({ section: 'a\nb' })],
    ['余計な項目', JSON.stringify({ ...JSON.parse(visible()), extra: 'x' })],
    ['JSON でない', '{'],
  ];
  t.ok('断片: 不正な形は全部止める', bad.every(([, text]) => validateFragment('a-pr.json', text).length > 0));
  t.ok('断片: ファイル名は小写字母・数字・ハイフンの .json', validateFragment('A_PR.json', visible()).length > 0 && validateFragment('ok-name-123.json', visible()).length === 0);
  const badTitles = [
    ['空', visible({ title: ' ' })],
    ['改行', visible({ title: 'a\nb' })],
    ['41 字', visible({ title: 'あ'.repeat(41) })],
    ['末尾が句点', visible({ title: '直しました。' })],
    ['section の名前', visible({ title: '修正' })],
  ];
  t.ok('断片: title の形は PR で足した断片で確かめる（公開側は既存の断片を止めない）', badTitles.every(([, text]) => validateFragment('a-pr.json', text).length === 0 && validateNewFragment('a-pr.json', text).length > 0));
  {
    const missingTitle = validateNewFragment('added.json', visible({ section: '改善' }));
    const wrongSection = validateNewFragment('added.json', titled({ section: '修正' }));
    t.ok('断片: PR で足した断片は title と 3 分類を強制する（visible:false は今のまま）',
      validateNewFragment('added.json', titled()).length === 0 && validateNewFragment('added.json', internal()).length === 0
      && missingTitle.some((e) => e.includes('title を付ける')) && wrongSection.some((e) => e.includes('section は')), JSON.stringify({ missingTitle, wrongSection }));
  }

  // ---- PR の lint ----
  {
    const lintScript = path.join(ROOT, 'tests', 'lint-release-notes.mjs');
    const dirs = [];
    const makeLintRepo = () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'release-notes-lint-'));
      git(dir, 'init', '-q', '-b', 'main');
      git(dir, 'config', 'user.email', 'a@example.com');
      git(dir, 'config', 'user.name', 'a');
      git(dir, 'config', 'core.autocrlf', 'false');
      put(dir, 'core/a.mjs', 'export const a = 1;\n');
      put(dir, 'releases/unreleased/existing-old.json', visible({ section: '古い節', items: ['前からある変更です。'] }));
      const base = commit(dir, 'base');
      return { dir, base };
    };
    const runCase = (fragments) => {
      const { dir, base } = makeLintRepo();
      dirs.push(dir);
      put(dir, 'core/a.mjs', 'export const a = 2;\n');
      for (const [name, text] of Object.entries(fragments)) put(dir, `releases/unreleased/${name}`, text);
      const head = commit(dir, 'head');
      return spawnSync(process.execPath, [lintScript, base, head], { cwd: dir, encoding: 'utf8' });
    };
    try {
      const { dir } = makeLintRepo();
      dirs.push(dir);
      const staged = () => spawnSync(process.execPath, [lintScript, '--staged'], { cwd: dir, encoding: 'utf8' });
      const file = 'releases/unreleased/new-fix.json';
      put(dir, 'core/a.mjs', 'export const a = 2;\n');
      git(dir, 'add', 'core/a.mjs');
      const none = staged();
      t.ok('ステージ: 出荷物だけの途中のコミットに断片を求めない', none.status === 0, none.stderr);

      for (const [extra, reason] of [
        [{ title: 'あ'.repeat(41) }, 'title は 40 字以内'],
        [{ items: ['一', '二', '三'] }, 'items は 1〜2 行'],
      ]) {
        put(dir, file, titled(extra));
        git(dir, 'add', file);
        put(dir, file, titled());
        const invalid = staged();
        t.ok(`ステージ: 作業中の断片を直しても追加した版で止める（${reason}）`,
          invalid.status === 1 && invalid.stderr.includes(file) && invalid.stderr.includes(reason), invalid.stderr);
      }
      git(dir, 'add', file);
      put(dir, file, '{');
      put(dir, 'releases/unreleased/existing-old.json', visible());
      git(dir, 'add', 'releases/unreleased/existing-old.json');
      const valid = staged();
      t.ok('ステージ: 追加した版が正しければ、未ステージの変更と既存の断片の編集は検査しない', valid.status === 0, valid.stderr);

      const okLint = runCase({ 'new-fix.json': titled(), 'new-hidden.json': internal() });
      t.ok('lint: 追加した断片が新しい形なら通り、既存の title 無し・古い section は通す', okLint.status === 0, `${okLint.stdout}${okLint.stderr}`);
      const badLint = runCase({ 'bad-missing.json': visible({ section: '改善' }), 'bad-section.json': titled({ section: '修正' }) });
      const badOut = `${badLint.stdout}${badLint.stderr}`;
      t.ok('lint: 足された断片の title 無しと section 違いを断り、既存の断片は断らない。失敗には新しい形の例を出す',
        badLint.status === 1 && badOut.includes('bad-missing.json') && badOut.includes('title を付ける') && badOut.includes('bad-section.json') && badOut.includes('section は')
        && badOut.includes('"title": "音声入力を止めた後のカーソル位置を修正"') && !badOut.includes('existing-old.json'), badOut);
    } finally {
      for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  // ---- 集約 ----
  const fragments = [
    { file: 'b.json', section: '通話とチャット', items: ['通話を始められます。', 'チャットに残ります。'] },
    { file: 'c.json', section: 'ワークスペース', items: ['表を直しました。'] },
    { file: 'd.json', section: '通話とチャット', items: ['通話を始められます。', '着信を直しました。'] },
    { file: 'e.json', visible: false },
  ];
  const two = aggregateNotes({ version: '1.0.1-beta.1', date: '2026-12-13', fragments });
  t.ok('集約: section ごとにまとめ、同じ項目は重複させない・visible:false は出さない', two.sections.length === 2 && two.sections[0].items.join() === '通話を始められます。,チャットに残ります。,着信を直しました。' && two.sections[1].items.join() === '表を直しました。', JSON.stringify(two.sections));
  t.ok('見出し: title の無い断片だけなら section 名をつなぐ（「を変えた」は付けない）', aggregateNotes({ version: 'v', date: 'd', fragments: fragments.slice(0, 1) }).title === '通話とチャット' && two.title === '通話とチャットとワークスペース', two.title);
  const many = aggregateNotes({ version: 'v', date: 'd', fragments: [
    { section: 'A', items: ['a'] }, { section: 'B', items: ['b'] }, { section: 'C', items: ['c'] },
  ] });
  t.ok('見出し: 3 つ以上なら最初の 2 つに「など」を付ける', many.title === 'AとBなど', many.title);

  const titledFix = { file: 't1.json', title: 'カーソル位置を修正', section: '不具合の修正', items: ['カーソル位置を直しました。'] };
  const oneTitle = aggregateNotes({ version: 'v', date: 'd', fragments: [titledFix] });
  t.ok('見出し: title のある断片が 1 件なら、その title を使う', oneTitle.title === 'カーソル位置を修正', oneTitle.title);
  const mixed = aggregateNotes({ version: 'v', date: 'd', fragments: [
    titledFix,
    { file: 't2.json', section: '改善', items: ['動作を速くしました。'] },
    { file: 't3.json', section: '不具合の修正', items: ['音が出ないのを直しました。'] },
  ] });
  t.ok('見出し: title 有りと無しが混ざるときは title を選び、ほかの見える断片の件数を付ける', mixed.title === 'カーソル位置を修正 ほか 2 件', mixed.title);
  const ranked = aggregateNotes({ version: 'v', date: 'd', fragments: [
    { file: 'z-bug.json', title: '不具合を直した', section: '不具合の修正', items: ['不具合を直しました。'] },
    { file: 'y-feature.json', title: '新しいことができる', section: '新機能', items: ['新しいことができます。'] },
    { file: 'x-improve.json', title: '動作を速くした', section: '改善', items: ['動作を速くしました。'] },
  ] });
  const rankedWithoutFeature = aggregateNotes({ version: 'v', date: 'd', fragments: [
    { file: 'z-bug.json', title: '不具合を直した', section: '不具合の修正', items: ['別の不具合を直しました。'] },
    { file: 'x-improve.json', title: '動作を速くした', section: '改善', items: ['別の所を速くしました。'] },
  ] });
  t.ok('見出し: 分類は新機能・改善・不具合の修正の順に選ぶ', ranked.title === '新しいことができる ほか 2 件' && rankedWithoutFeature.title === '動作を速くした ほか 1 件', `${ranked.title} / ${rankedWithoutFeature.title}`);
  const sameRank = aggregateNotes({ version: 'v', date: 'd', fragments: [
    { file: 'z-first.json', title: '先に書いた新機能', section: '新機能', items: ['先の新機能です。'] },
    { file: 'a-second.json', title: '後に書いた新機能', section: '新機能', items: ['後の新機能です。'] },
  ] });
  t.ok('見出し: 同じ分類では断片の並びどおりに選ぶ', sameRank.title === '先に書いた新機能 ほか 1 件', sameRank.title);
  const duplicateCount = aggregateNotes({ version: 'v', date: 'd', fragments: [
    titledFix,
    { file: 'count-1.json', section: '改善', items: ['速くしました。'] },
    { file: 'count-2.json', section: '改善', items: ['カーソル位置を直しました。'] },
  ] });
  t.ok('見出し: items が全部重複で載らない断片は「ほか N 件」に数えない', duplicateCount.title === 'カーソル位置を修正 ほか 1 件', duplicateCount.title);
  const fixed = aggregateNotes({ version: 'v', date: 'd', fragments: [
    { file: 'r1.json', section: '修正', items: ['止まるのを直しました。'] },
    { file: 'r2.json', section: '不具合の修正', items: ['音が出ないのを直しました。'] },
    { file: 'r3.json', section: '変更', items: ['名前を変えました。'] },
  ] });
  t.ok('集約: section「修正」は「不具合の修正」にまとめ、「変更」は残す',
    fixed.sections.length === 2 && fixed.sections[0].title === '不具合の修正' && fixed.sections[0].items.join() === '止まるのを直しました。,音が出ないのを直しました。' && fixed.sections[1].title === '変更' && fixed.title === '不具合の修正と変更', JSON.stringify(fixed));
  const duplicate = aggregateNotes({ version: 'v', date: 'd', fragments: [fragments[0], { ...fragments[0], section: '別の節' }] });
  t.ok('重複を除いた後に空の節を残さない', duplicate.sections.length === 1);
  const none = aggregateNotes({ version: 'v', date: 'd', fragments: [{ visible: false }] });
  t.ok('見える断片が無ければ、利用者に見える変更が無い 1 行の原稿にする', none.title === '内部の改善' && none.sections[0].items[0].includes('ありません'));
}
