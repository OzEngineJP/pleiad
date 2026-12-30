// 版上げのスクリプト（scripts/release-bump.mjs。正式版と α）: 引数・版の書き換え（CRLF を保つ）・原稿の検査と、一時の git リポジトリ（origin は bare）での一連の流れ。
//   先行版（β）は手で打てない: main から手動で出す（scripts/release-version.mjs）
//   - 前提が外れたら何も書かずに止まる（clean でない・版が古い・タグがある・origin より遅れている・原稿の雛形のまま）
//   - 通れば package.json 1 か所・package-lock.json 2 か所・原稿・web/release-info.json・web/release-info-full.json の 5 ファイルだけを commit し、タグ v<版> を作る
// - push は明示したときだけ。正式版ブランチとタグを一緒に送る。
//   - release:prepare / 原稿の検査が落ちたら、版と生成物を元に戻して commit もタグも作らない
//   - α（X.Y.Z-alpha.N）は統合ブランチ（integ/*）の上でだけ打て、タグは alpha-v<版>。X.Y.Z は β・安定版より新しくする。
//     --push は統合ブランチとタグを送り、公開を gh workflow run で起こす（origin が GitHub でなければ起こさない）。統合後の β はどの α より新しくする
//     α の前に、形式の番号（DATA_SCHEMA・PROTOCOL_VERSION・IPC_RANGE）が origin/main を超えないことと、GitHub の守り（ruleset）を確かめる
//     （scripts/release-alpha-guard.mjs。公開の CI の source ジョブも同じ物を CLI で使う）
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { ROOT } from '../lib/server.mjs';
import { releaseCommitParent, releaseBumpFiles } from '../../scripts/release-files.mjs';
import { readFragments } from '../../scripts/release-notes-fragments.mjs';
import { parseArgs, UsageError, bumpPackageJson, bumpPackageLock, checkNotes, notesTemplate, TEMPLATE_TITLE, TEMPLATE_ITEM, alphaCoreError, githubRepoOf } from '../../scripts/release-bump.mjs';
import { FORMAT_RULE, FORMAT_MARKERS, readMarker, formatErrors, refPatternMatches, protectionErrors, loadRulesets, ALPHA_RELEASE_WARN, alphaReleaseCountWarning } from '../../scripts/release-alpha-guard.mjs';

export const name = 'release-bump';
export const title = '版上げのスクリプト（正式版・α）: 先行版は打てない・前提の検査・版の書き換え（CRLF のまま）・commit とタグ・--push のときだけ atomic に送る';

const throws = (fn) => { try { fn(); return null; } catch (e) { return e; } };
const CRLF = (s) => s.replace(/\n/g, '\r\n');
const noLoneLf = (s) => !/(^|[^\r])\n/.test(s);

const PKG = (v) => CRLF(`{\n  "name": "agent-host",\n  "private": true,\n  "version": "${v}",\n  "type": "module",\n  "scripts": {\n    "release:prepare": "node scripts/release-info.mjs"\n  }\n}\n`);
const LOCK = (v) => CRLF(`{\n  "name": "agent-host",\n  "version": "${v}",\n  "lockfileVersion": 3,\n  "requires": true,\n  "packages": {\n    "": {\n      "name": "agent-host",\n      "version": "${v}",\n      "license": "Apache-2.0",\n      "dependencies": {\n        "x": "^1.0.0"\n      }\n    },\n    "node_modules/x": {\n      "version": "1.0.0"\n    }\n  }\n}\n`);
// ruleset の偽の応答は、OzEngineJP/pleiad に入れた形に合わせる: 「release tags」が v* と alpha-v* のタグの作成・更新・削除を
// admin だけに、「protect integ」が integ/* のブランチの削除と non-fast-forward を禁じる。入れる前は main と v* だけだった
const ruleset = (id, name, target, include, rules, extra = {}) => ({ id, name, target, enforcement: 'active', conditions: { ref_name: { exclude: [], include } }, rules: rules.map((type) => ({ type })), bypass_actors: [], ...extra });
const TAG_RULES = ['creation', 'update', 'deletion'], BRANCH_RULES = ['deletion', 'non_fast_forward'];
const ADMIN = { bypass_actors: [{ actor_id: 5, actor_type: 'RepositoryRole', bypass_mode: 'always' }] };
const PROTECT_MAIN = ruleset(23854151, 'protect main', 'branch', ['~DEFAULT_BRANCH'], ['deletion', 'non_fast_forward', 'pull_request']);
const RELEASE_TAGS = ruleset(23854152, 'release tags', 'tag', ['refs/tags/v*', 'refs/tags/alpha-v*'], TAG_RULES, ADMIN);
const PROTECT_INTEG = ruleset(28810903, 'protect integ', 'branch', ['refs/heads/integ/*'], BRANCH_RULES);
const RULESETS_BEFORE = [PROTECT_MAIN, ruleset(23854152, 'release tags', 'tag', ['refs/tags/v*'], TAG_RULES, ADMIN)];
const RULESETS_INSTALLED = [PROTECT_INTEG, PROTECT_MAIN, RELEASE_TAGS];

const notes = (version, extra = {}) => JSON.stringify({ version, date: '2026-10-08', title: `${version} の見出し`, sections: [{ title: '変わったこと', items: [`${version} で変わったこと`] }], ...extra }, null, 2) + '\n';

export default async function (t) {
  // ---- 引数 ---------------------------------------------------------------------------------------------------------
  {
    const a = parseArgs(['v0.12.0', '--stable', '--notes', 'n.json', '--trailer', 'A: 1', '--trailer', 'B: 2', '--push', '--skip-checks', '--subject', 'S']);
    t.ok('引数: 版（先頭の v は外す）・--notes・--trailer（何回でも）・--push・--skip-checks・--subject', a.version === '0.12.0' && a.stable && a.notes === 'n.json' && a.trailers.join() === 'A: 1,B: 2' && a.push && !a.offline && a.skipChecks && a.subject === 'S');
    const p = parseArgs(['1.0.0', '--stable']);
    t.ok('既定は push しない・dry-run でない', p.version === '1.0.0' && p.stable && !p.push && !p.dryRun && !p.offline && !p.skipChecks);
    t.ok('main を早送りする --from は廃止', throws(() => parseArgs(['1.0.0', '--stable', '--from', 'integ/x'])) instanceof UsageError);
    const bad = [[[], '版が無い'], [['abc'], '版の形'], [['1.0'], '版の形'], [['1.0.0-rc.1'], 'beta 以外'], [['1.0.0', '--stable', '1.0.1'], '版が 2 つ'], [['1.0.0', '--stable', '--wat'], '知らないオプション'], [['1.0.0', '--stable', '--notes'], '値が無い'], [['1.0.0', '--stable', '--notes', '--push'], '値が無い（次が別のオプション）'], [['1.0.0', '--stable', '--push', '--dry-run'], '同時に使えない'], [['1.0.0'], '正式版に --stable が無い'], [['1.0.0-beta.1'], '先行版は手で打たない'], [['1.0.0-beta.1', '--stable'], '先行版は --stable でも打てない'], [['1.0.0-beta.1', '--push-existing'], '先行版は --push-existing でも送れない'], [['0.12.1-alpha.1', '--push-existing'], 'α に --push-existing']];
    for (const [argv, why] of bad) t.ok(`不正な引数は UsageError: ${argv.join(' ')}（${why}）`, throws(() => parseArgs(argv)) instanceof UsageError);
    const beta = throws(() => parseArgs(['0.12.0-beta.1']));
    t.ok('先行版（X.Y.Z-beta.N）は「main からタグなしで手動実行する」と案内して止まる', beta instanceof UsageError && beta.message.includes('main からタグなしで手動実行する') && beta.message.includes('0.12.0-beta.1'), beta?.message);
    const al = parseArgs(['alpha-v0.12.1-alpha.2']);
    t.ok('α: 版（先頭の alpha-v も外す）は --stable なしで通り、種類は alpha（正式版は stable）', al.version === '0.12.1-alpha.2' && al.kind === 'alpha' && parseArgs(['0.12.1-alpha.1']).kind === 'alpha' && parseArgs(['0.12.0', '--stable']).kind === 'stable');
    for (const [argv, why] of [[['0.12.1-alpha.1', '--stable'], 'α に --stable'], [['0.12.1-alpha.1', '--from', 'integ/x'], 'α に --from'], [['0.12.1-alpha.1', '--push', '--offline'], 'α の --push に --offline（守りと形式を確かめずに送らない）']]) t.ok(`不正な引数は UsageError: ${argv.join(' ')}（${why}）`, throws(() => parseArgs(argv)) instanceof UsageError);
    t.ok('α の X.Y.Z: β・安定版の最新より新しくなければ、PATCH を上げた版を案内する', alphaCoreError('0.12.0-alpha.1', ['0.12.0-beta.3', '0.11.0']).includes('0.12.1-alpha.1') && alphaCoreError('0.11.9-alpha.1', ['0.12.0']).includes('0.12.1-alpha.1'));
    t.ok('α の X.Y.Z: β・安定版の最新より新しければ通る（ほかの α は比べない）', alphaCoreError('0.12.1-alpha.2', ['0.12.0-beta.3', '0.12.1-alpha.1']) === null && alphaCoreError('0.13.0-alpha.1', ['0.12.0']) === null);
    t.ok('公開を起こす先: origin が GitHub のときだけ owner/repo（ほかは null）', githubRepoOf('https://github.com/OzEngineJP/pleiad.git') === 'OzEngineJP/pleiad' && githubRepoOf('git@github.com:OzEngineJP/pleiad.git') === 'OzEngineJP/pleiad' && githubRepoOf('https://github.com/a/b') === 'a/b' && githubRepoOf('D:/tmp/origin.git') === null && githubRepoOf('') === null);
  }

  // ---- α の確かめ（scripts/release-alpha-guard.mjs）------------------------------------------------------------------------
  {
    t.ok('形式の番号: const・export const の数と [下限, 上限] を読む（注釈の中や形が違えば null）', readMarker('export const DATA_SCHEMA = 6;', 'DATA_SCHEMA') === 6 && JSON.stringify(readMarker('x\nconst IPC_RANGE = [1, 2];\n', 'IPC_RANGE')) === '[1,2]' && readMarker('// DATA_SCHEMA = 6', 'DATA_SCHEMA') === null && readMarker('export const DATA_SCHEMA = "6";', 'DATA_SCHEMA') === null && readMarker(null, 'DATA_SCHEMA') === null);
    t.ok('形式の番号: 本物のファイル（core・desktop）から読める（場所や書き方が変わったら、この試験と FORMAT_MARKERS を直す）', FORMAT_MARKERS.every(({ file, name }) => readMarker(fs.readFileSync(path.join(ROOT, file), 'utf8'), name) !== null));
    const fmt = (over = {}) => ({ 'core/data-schema.mjs': 'export const DATA_SCHEMA = 6;\n', 'core/protocol.mjs': 'export const PROTOCOL_VERSION = 4;\n', 'core/main-link.mjs': 'export const IPC_RANGE = [1, 1];\n', 'desktop/server-link.cjs': 'const IPC_RANGE = [1, 1];\n', ...over });
    const cmp = (head, base = fmt()) => formatErrors((side, f) => (side === 'head' ? head : base)[f] ?? null);
    t.ok('形式の番号: main と同じなら通る・main の方が上（main が先に上げた）でも通る', cmp(fmt()).length === 0 && cmp(fmt(), fmt({ 'core/data-schema.mjs': 'export const DATA_SCHEMA = 7;\n' })).length === 0);
    const up = cmp(fmt({ 'core/data-schema.mjs': 'export const DATA_SCHEMA = 7;\n' }));
    t.ok('形式の番号: DATA_SCHEMA が main より上なら止め、「形式を上げる変更は先に main へ入れる」と出す', up.length === 1 && up[0].includes('DATA_SCHEMA') && up[0].includes(FORMAT_RULE), up.join(' | '));
    t.ok('形式の番号: PROTOCOL_VERSION・IPC_RANGE（上限も下限も）が上でも止める', cmp(fmt({ 'core/protocol.mjs': 'export const PROTOCOL_VERSION = 5;\n' })).length === 1 && cmp(fmt({ 'core/main-link.mjs': 'export const IPC_RANGE = [1, 2];\n' })).length === 1 && cmp(fmt({ 'desktop/server-link.cjs': 'const IPC_RANGE = [2, 2];\n' })).length === 1);
    t.ok('形式の番号: 片方にだけ有る・読めないときは止める（確かめられないまま出さない）。どちらにも無いファイルは飛ばす', cmp(fmt({ 'core/protocol.mjs': undefined })).length === 1 && cmp(fmt({ 'core/protocol.mjs': 'export let PROTOCOL_VERSION = 4;\n' })).length === 1 && formatErrors(() => null).length === 0);

    const rs = ruleset, tagRules = TAG_RULES, branchRules = BRANCH_RULES;
    const protectMain = PROTECT_MAIN, releaseTags = RELEASE_TAGS, protectInteg = PROTECT_INTEG;
    const before = RULESETS_BEFORE, installed = RULESETS_INSTALLED;
    const missingBefore = protectionErrors(before);
    t.ok('GitHub の守り: 入れる前の形（main と v* のタグだけ）では、alpha-v* のタグと integ/* のブランチの 2 つとも足りないと出す', missingBefore.length === 2 && missingBefore[0].includes('alpha-v*') && missingBefore[1].includes('integ/*') && protectionErrors([]).length === 2, missingBefore.join(' | '));
    t.ok('GitHub の守り: 入れた形（release tags に alpha-v*・protect integ）は「守りがある」。これから使うタグと統合ブランチを渡しても同じ', protectionErrors(installed).length === 0 && protectionErrors(installed, { tag: 'refs/tags/alpha-v0.12.1-alpha.1', branch: 'refs/heads/integ/stage2-beta1' }).length === 0);
    const nested = protectionErrors(installed, { branch: 'refs/heads/integ/a/b' });
    t.ok('GitHub の守り: integ/* に当たらない統合ブランチ（integ/a/b。* は / をまたがない）を使うなら止める', nested.length === 1 && nested[0].includes('refs/heads/integ/a/b'), nested.join(' | '));
    const partial = protectionErrors([protectInteg, protectMain, { ...releaseTags, rules: [{ type: 'creation' }, { type: 'deletion' }] }]);
    t.ok('GitHub の守り: 規則が足りなければ、足りない規則を名指しする', partial.length === 1 && partial[0].includes('update') && !partial[0].includes('creation'), partial.join(' | '));
    t.ok('GitHub の守り: 有効でない ruleset・除外で当たらない ruleset は数えない', protectionErrors([protectMain, { ...releaseTags, enforcement: 'evaluate' }, protectInteg]).length === 1 && protectionErrors([protectMain, releaseTags, { ...protectInteg, conditions: { ref_name: { include: ['refs/heads/integ/*'], exclude: ['refs/heads/integ/n1'] } } }]).length === 1);
    t.ok('GitHub の守り: 別々の ruleset・~ALL・** でも守れる。v* は alpha-v に当たらない', protectionErrors([rs(1, 'a', 'tag', ['refs/tags/alpha-v*'], ['creation']), rs(2, 'b', 'tag', ['~ALL'], ['update', 'deletion']), rs(3, 'c', 'branch', ['refs/heads/**'], branchRules)]).length === 0 && refPatternMatches('refs/heads/integ/*', 'refs/heads/integ/a') && !refPatternMatches('refs/tags/v*', 'refs/tags/alpha-v1.0.1-alpha.1'));
    const asked = [];
    const loaded = await loadRulesets((p) => { asked.push(p); return p.endsWith('?per_page=100') ? [{ id: 1, target: 'tag', enforcement: 'active' }, { id: 2, target: 'branch', enforcement: 'disabled' }, { id: 3, target: 'push', enforcement: 'active' }] : { id: Number(p.split('/').pop()) }; }, 'o/r');
    t.ok('GitHub の守り: 詳細は有効なタグ・ブランチの ruleset だけ読む', loaded.length === 1 && loaded[0].id === 1 && asked.join() === 'repos/o/r/rulesets?per_page=100,repos/o/r/rulesets/1', asked.join());
    const tags = (n) => [...Array.from({ length: n }, (_, i) => `alpha-v0.1.${i}-alpha.1`), 'v0.1.0', 'v0.1.1-beta.1'];
    t.ok(`α の Release: ${ALPHA_RELEASE_WARN} 件までは注意しない・超えたら注意する（β・安定版は数えない）`, alphaReleaseCountWarning(tags(ALPHA_RELEASE_WARN)) === null && String(alphaReleaseCountWarning(tags(ALPHA_RELEASE_WARN + 1))).includes(`${ALPHA_RELEASE_WARN + 1} 件`));
  }

  // ---- 版の書き換え --------------------------------------------------------------------------------------------------
  {
    const pj = bumpPackageJson(PKG('0.1.0-beta.2'), '0.1.0-beta.2', '0.1.0-beta.3');
    t.ok('package.json: version の 1 行だけが変わり、CRLF のまま', pj === PKG('0.1.0-beta.3') && noLoneLf(pj));
    const lk = bumpPackageLock(LOCK('0.1.0-beta.2'), '0.1.0-beta.2', '0.1.0-beta.3');
    const parsed = JSON.parse(lk);
    t.ok('package-lock.json: 先頭と packages[""] の 2 か所だけが変わり（依存の version は変えない）、CRLF のまま', lk === LOCK('0.1.0-beta.3') && parsed.version === '0.1.0-beta.3' && parsed.packages[''].version === '0.1.0-beta.3' && parsed.packages['node_modules/x'].version === '1.0.0' && noLoneLf(lk));
    t.ok('LF のファイルは LF のまま', bumpPackageJson(PKG('1.0.0').replace(/\r\n/g, '\n'), '1.0.0', '1.0.1').includes('"version": "1.0.1",\n') && !bumpPackageJson(PKG('1.0.0').replace(/\r\n/g, '\n'), '1.0.0', '1.0.1').includes('\r'));
    t.ok('今の版と違う・version の行が無いときは例外（別の版のファイルを黙って書き換えない）', throws(() => bumpPackageJson(PKG('1.0.0'), '0.9.0', '1.0.1')) !== null && throws(() => bumpPackageLock('{}', '1.0.0', '1.0.1')) !== null);
  }

  // ---- 原稿 ---------------------------------------------------------------------------------------------------------
  {
    const ok = checkNotes(notes('1.0.0'), '1.0.0', '2026-10-08');
    t.ok('原稿: 正しい原稿は問題なし・日付が今日でなければ注意（止めない）', ok.errors.length === 0 && ok.warnings.length === 0 && checkNotes(notes('1.0.0'), '1.0.0', '2026-10-09').warnings.length === 1 && checkNotes(notes('1.0.0'), '1.0.0', '2026-10-09').errors.length === 0);
    const tpl = checkNotes(notesTemplate('1.0.0', '2026-10-08'), '1.0.0', '2026-10-08');
    t.ok('原稿: 雛形のまま（見出し・本文）は止める', tpl.errors.some((e) => e.includes('title')) && tpl.errors.some((e) => e.includes('雛形のまま')), tpl.errors.join(' | '));
    t.ok('原稿の雛形は版・日付・雛形の字を持ち、CRLF を指定すれば CRLF', JSON.parse(notesTemplate('1.0.0', '2026-10-08')).title === TEMPLATE_TITLE && notesTemplate('1.0.0', 'd').includes(TEMPLATE_ITEM) && noLoneLf(notesTemplate('1.0.0', 'd', '\r\n')));
    t.ok('原稿: 版の不一致・日付の形・JSON でない・節が空は止める', checkNotes(notes('1.0.1'), '1.0.0', 'x').errors.length === 1 && checkNotes(notes('1.0.0', { date: '10/08' }), '1.0.0', 'x').errors.length === 1 && checkNotes('{', '1.0.0', 'x').errors.length === 1 && checkNotes(notes('1.0.0', { sections: [] }), '1.0.0', 'x').errors.length === 1);
  }

  // ---- 一時の git リポジトリで一連の流れ -------------------------------------------------------------------------------------
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pleiad-release-bump-'));
  try {
    const env = { ...process.env, GH_PROMPT_DISABLED: '1', GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1' };
    for (const k of Object.keys(env)) if (/^GIT_(DIR|WORK_TREE|INDEX_FILE)$/.test(k)) delete env[k];
    const sh = (cmd, args, cwd) => { const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', env, windowsHide: true }); return { code: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}`, stdout: String(r.stdout ?? '').trim() }; };
    const git = (cwd, ...args) => { const r = sh('git', args, cwd); if (r.code !== 0) throw new Error(`git ${args.join(' ')}: ${r.out}`); return r.stdout; };
    const origin = path.join(tmp, 'origin.git');
    const work = path.join(tmp, 'work');
    const other = path.join(tmp, 'other');
    fs.mkdirSync(origin);
    git(origin, 'init', '-q', '--bare', '-b', 'main');
    fs.mkdirSync(path.join(work, 'releases'), { recursive: true });
    fs.mkdirSync(path.join(work, 'web'));
    fs.mkdirSync(path.join(work, 'scripts'));
    fs.mkdirSync(path.join(work, 'desktop'));
    git(work, 'init', '-q', '-b', 'main');
    for (const [k, v] of [['user.name', 'T'], ['user.email', 't@example.com'], ['core.autocrlf', 'false'], ['commit.gpgsign', 'false'], ['tag.gpgsign', 'false']]) git(work, 'config', k, v);
    for (const f of ['release-branch.mjs', 'verified-main.mjs', 'release-version.mjs', 'release-files.mjs', 'release-info.mjs', 'release-bump.mjs', 'release-alpha-guard.mjs', 'release-notes-fragments.mjs']) fs.copyFileSync(path.join(ROOT, 'scripts', f), path.join(work, 'scripts', f));
    // 形式の番号のファイル（α の版上げが origin/main と比べる）。中身は番号の行だけ
    fs.mkdirSync(path.join(work, 'core'));
    const formatFiles = { 'core/data-schema.mjs': 'export const DATA_SCHEMA = 6;\n', 'core/protocol.mjs': 'export const PROTOCOL_VERSION = 4;\n', 'core/main-link.mjs': 'export const IPC_RANGE = [1, 1];\n', 'desktop/server-link.cjs': 'const IPC_RANGE = [1, 1];\n' };
    for (const [f, text] of Object.entries(formatFiles)) fs.writeFileSync(path.join(work, f), text);
    // release-info.mjs は版の比較を web/versions.mjs から読む（画面と同じもの）。版の種類とタグは desktop/release-channel.cjs
    fs.copyFileSync(path.join(ROOT, 'web', 'versions.mjs'), path.join(work, 'web', 'versions.mjs'));
    // release-channel.cjs は mac のフィードの名前を desktop/mac-feeds.cjs の macFeedNames から決める（一緒に写す）
    for (const f of ['release-channel.cjs', 'mac-feeds.cjs']) fs.copyFileSync(path.join(ROOT, 'desktop', f), path.join(work, 'desktop', f));
    fs.writeFileSync(path.join(work, '.gitignore'), 'temporary/\n');
    fs.writeFileSync(path.join(work, 'package.json'), PKG('0.1.0-beta.2'));
    fs.writeFileSync(path.join(work, 'package-lock.json'), LOCK('0.1.0-beta.2'));
    fs.writeFileSync(path.join(work, 'releases', '0.1.0-beta.1.json'), CRLF(notes('0.1.0-beta.1')));
    fs.writeFileSync(path.join(work, 'releases', '0.1.0-beta.2.json'), CRLF(notes('0.1.0-beta.2')));
    fs.mkdirSync(path.join(work, 'releases', 'unreleased'), { recursive: true });
    fs.writeFileSync(path.join(work, 'releases', 'unreleased', 'test-change.json'), JSON.stringify({ visible: false }) + '\n');
    fs.writeFileSync(path.join(work, 'other.txt'), 'x\n');
    git(work, 'add', '-A');
    git(work, 'commit', '-q', '-m', 'base');
    sh(process.execPath, ['scripts/release-info.mjs'], work);
    git(work, 'add', '-A');
    git(work, 'commit', '-q', '-m', 'generated');
    git(work, 'remote', 'add', 'origin', origin);
    git(work, 'push', '-q', '-u', 'origin', 'main');
    const startBranch = v => {
      git(work, 'checkout', '-q', '-b', 'release/' + v);
      git(work, 'push', '-q', 'origin', 'HEAD');
    };
    startBranch('0.1.0');
    const baseSha = git(work, 'rev-parse', 'HEAD');
    const bump = (args) => sh(process.execPath, ['scripts/release-bump.mjs', ...args], work);
    const untouched = (extra = []) => git(work, 'status', '--porcelain', '--untracked-files=all').split(/\r?\n/).filter(Boolean).every((l) => extra.includes(l));
    const files = (sha) => git(work, 'show', '--name-only', '--format=', sha).split(/\r?\n/).filter(Boolean).sort();

    // 原稿が無い: 雛形を置いて 3 で止まる。書き換えない。雛形のまま打ち直しても止まる
    {
      const r = bump(['0.1.0', '--stable', '--skip-checks']);
      const tpl = path.join(work, 'releases', '0.1.0.json');
      t.ok('原稿が無いと、雛形（CRLF のリポジトリでは CRLF）を置いて終了コード 3・版は書き換えない', r.code === 3 && fs.existsSync(tpl) && noLoneLf(fs.readFileSync(tpl, 'utf8')) && fs.readFileSync(path.join(work, 'package.json'), 'utf8') === PKG('0.1.0-beta.2') && untouched(['?? releases/0.1.0.json']), `${r.code} ${r.out}`);
      const again = bump(['0.1.0', '--stable', '--skip-checks']);
      t.ok('雛形のまま打ち直すと、何も書かずに止まる（終了コード 1・版は元のまま）', again.code === 1 && again.out.includes('雛形のまま') && fs.readFileSync(path.join(work, 'package.json'), 'utf8') === PKG('0.1.0-beta.2'), again.out);
      fs.rmSync(tpl);
    }

    // 前提が外れたら何も書かない
    {
      const check = (label, r, needle) => t.ok(`前提: ${label}は止まる（終了コード 1・何も書かない）`, r.code === 1 && r.out.includes(needle) && fs.readFileSync(path.join(work, 'package.json'), 'utf8') === PKG('0.1.0-beta.2'), `${r.code} ${r.out}`);
      fs.writeFileSync(path.join(work, 'other.txt'), 'changed\n');
      check('作業ツリーが clean でない', bump(['0.1.0', '--stable', '--offline', '--dry-run']), 'clean でない');
      git(work, 'checkout', '--', 'other.txt');
      check('版が今までの最新より古い（0.0.1）', bump(['0.0.1', '--stable', '--offline', '--dry-run']), '新しくない');
      check('最新より古い版（0.0.9）', bump(['0.0.9', '--stable', '--offline', '--dry-run']), '新しくない');
      git(work, 'tag', 'v0.1.0');
      check('タグがローカルにもう有る', bump(['0.1.0', '--stable', '--offline', '--dry-run']), 'ローカルにもう有る');
      git(work, 'tag', '-d', 'v0.1.0');
      git(work, 'checkout', '-q', '-b', 'topic');
      check('版に対応しないブランチ', bump(['0.1.0', '--stable', '--offline', '--dry-run']), 'release/0.1.0');
      git(work, 'checkout', '-q', 'release/0.1.0');
      git(work, 'branch', '-q', '-D', 'topic');
      // origin に別の commit・タグがある
      git(tmp, 'clone', '-q', origin, other);
      for (const [k, v] of [['user.name', 'T'], ['user.email', 't@example.com'], ['core.autocrlf', 'false'], ['commit.gpgsign', 'false']]) git(other, 'config', k, v);
      fs.writeFileSync(path.join(other, 'ahead.txt'), 'a\n');
      git(other, 'add', '-A');
      git(other, 'commit', '-q', '-m', 'ahead');
      git(other, 'tag', 'v0.1.0');
      git(other, 'push', '-q', 'origin', 'HEAD:release/0.1.0', 'v0.1.0');
      check('タグが origin にもう有る', bump(['0.1.0', '--stable', '--dry-run']), 'origin にもう有る');
      const tagsGone = sh('git', ['push', '-q', 'origin', ':refs/tags/v0.1.0'], other);
      check('origin の先頭と違う', bump(['0.1.0', '--stable', '--dry-run']), '先頭と一致しない');
      t.ok('（準備）origin のタグを消せた', tagsGone.code === 0, tagsGone.out);
      git(work, 'pull', '-q', '--ff-only', 'origin', 'release/0.1.0');
      sh('git', ['tag', '-d', 'v0.1.0'], work);   // pull が、消す前に origin にあったタグを取ってくることがある
    }

    // 先行版は手で打たない（main からタグなしで手動実行する）。正式版は --stable を明示する。引数は版や原稿を書き換える前に検査する。
    {
      const head = git(work, 'rev-parse', 'HEAD');
      for (const [args, message] of [
        [['0.2.0'], '正式版 0.2.0 には --stable を付ける'],
        [['0.2.0-beta.1'], '先行版 0.2.0-beta.1 は main からタグなしで手動実行する'],
        [['0.2.0-beta.1', '--stable'], '先行版 0.2.0-beta.1 は main からタグなしで手動実行する'],
        [['0.2.0-beta.1', '--push-existing'], '先行版 0.2.0-beta.1 は main からタグなしで手動実行する'],
      ]) {
        const rejected = bump(args);
        t.ok(`引数: ${args.join(' ')} は案内を出して何も書かずに止まる`,
          rejected.code === 2 && rejected.out.includes(message) && untouched()
          && git(work, 'rev-parse', 'HEAD') === head && !git(work, 'tag', '--list', 'v0.2.0*'), rejected.out);
      }
    }

    // dry-run は何も書かない
    {
      const r = bump(['0.1.0', '--stable', '--dry-run']);
      t.ok('--dry-run: 原稿が無くても雛形を置かない・何も変えない（終了コード 0）', r.code === 0 && untouched() && !fs.existsSync(path.join(work, 'releases', '0.1.0.json')), `${r.code} ${r.out}`);
    }

    // 版上げ 1 回目: --notes で取り込み、push しない
    {
      const src = path.join(tmp, 'notes-0.1.0.json');
      fs.writeFileSync(src, notes('0.1.0'));
      const r = bump(['0.1.0', '--stable', '--notes', src, '--skip-checks', '--trailer', 'Co-Authored-By: Someone <s@example.com>']);
      const head = git(work, 'rev-parse', 'HEAD');
      const pkg = fs.readFileSync(path.join(work, 'package.json'), 'utf8');
      const lock = fs.readFileSync(path.join(work, 'package-lock.json'), 'utf8');
      t.ok('実際の版上げの変更一覧が許可一覧と一致し、公開前の検査が親を選ぶ', files(head).join() === releaseBumpFiles('0.1.0').sort().join() && releaseCommitParent(head, work)?.parent === git(work, 'rev-parse', 'HEAD~1'));
      t.ok('版上げ: commit は版・原稿・生成物の 5 ファイルだけ（package.json・package-lock.json・releases/<版>.json・web/release-info.json）', r.code === 0 && head !== baseSha && files(head).join() === ['package-lock.json', 'package.json', 'releases/0.1.0.json', 'web/release-info-full.json', 'web/release-info.json'].join(), `${r.code} ${files(head)} ${r.out}`);
      t.ok('package.json は 1 行・package-lock.json は 2 行だけが変わり、CRLF のまま', pkg === PKG('0.1.0') && lock === LOCK('0.1.0') && git(work, 'diff', '--numstat', 'HEAD~1', 'HEAD', '--', 'package.json').startsWith('1\t1') && git(work, 'diff', '--numstat', 'HEAD~1', 'HEAD', '--', 'package-lock.json').startsWith('2\t2') && noLoneLf(pkg) && noLoneLf(lock));
      t.ok('commit の題は `<版>: <原稿の見出し>`・末尾に --trailer', git(work, 'log', '-1', '--format=%s').startsWith('0.1.0: 0.1.0 の見出し') && git(work, 'log', '-1', '--format=%B').includes('\n\nCo-Authored-By: Someone <s@example.com>'));
      t.ok('タグ v<版> が commit に付く', git(work, 'rev-parse', 'v0.1.0^{commit}') === head);
      const web = JSON.parse(fs.readFileSync(path.join(work, 'web', 'release-info.json'), 'utf8'));
      t.ok('web/release-info.json は新しい版の原稿を先頭に持つ', web.version === '0.1.0' && web.releases[0].version === '0.1.0');
      t.ok('既定では push しない（origin の main もタグも動かない）・次に打つ命令を出す', git(origin, 'rev-parse', 'main') !== head && sh('git', ['rev-parse', '-q', '--verify', 'refs/tags/v0.1.0'], origin).code !== 0 && r.out.includes('node scripts/release-bump.mjs 0.1.0 --stable --push-existing') && r.out.includes('まだ push していない'), r.out);
      t.ok('作業ツリーは clean', untouched());
      t.ok('別の版のタグでは送らない', bump(['0.0.9', '--stable', '--push-existing']).code !== 0 && git(origin, 'rev-parse', 'main') !== head);
      t.ok('先行版は --push-existing でも送れない（手で打つ道が無い）', bump(['0.1.0-beta.2', '--push-existing']).code === 2 && git(origin, 'rev-parse', 'main') !== head);
      const sent = bump(['0.1.0', '--stable', '--push-existing']);
      t.ok('作成済みの版とタグだけを後から送れる', sent.code === 0 && git(origin, 'rev-parse', 'release/0.1.0') === head && git(origin, 'rev-parse', 'v0.1.0^{commit}') === head, sent.out);
    }

    // 版上げ 2 回目: 断片を消して手元で用意し、別のプロセスで作成済みの版だけを送る
    {
      startBranch('0.1.1');
      fs.writeFileSync(path.join(work, 'releases', '0.1.1.json'), CRLF(notes('0.1.1')));
      // main の更新許可は不要。
      const hooks = path.join(tmp, 'push-hooks');
      fs.mkdirSync(hooks);
      git(work, 'config', 'core.hooksPath', hooks);
      fs.writeFileSync(path.join(hooks, 'pre-push'), '#!/bin/sh\ntest "$PLEIAD_MAIN_UPDATE" != 1 && touch .git/push-checked\n', { mode: 0o755 });
      const parent = git(origin, 'rev-parse', 'main');
      const prepared = bump(['0.1.1', '--stable', '--skip-checks', '--consume-notes-fragments']);
      t.ok('用意の段階では main とタグを送らない', prepared.code === 0 && git(origin, 'rev-parse', 'main') === parent && !git(origin, 'tag', '-l', 'v0.1.1'), prepared.out);
      const r = bump(['0.1.1', '--stable', '--push-existing']);
      git(work, 'config', '--unset', 'core.hooksPath');
      const head = git(work, 'rev-parse', 'HEAD');
      t.ok('送るときの push フックには main の更新許可が届かない', fs.existsSync(path.join(work, '.git', 'push-checked')), r.out);
      t.ok('断片を削除した版も版上げだけの変更と認める', releaseCommitParent(head, work)?.parent === git(work, 'rev-parse', 'HEAD~1'));
      t.ok('--push-existing: release/0.1.1 とタグ v<版> が origin に一緒に届く（push の命令は --atomic）', r.code === 0 && git(origin, 'rev-parse', 'release/0.1.1') === head && git(origin, 'rev-parse', 'v0.1.1^{commit}') === head && r.out.includes('git push --atomic origin release/0.1.1 v0.1.1'), r.out);
      t.ok('--consume-notes-fragments: 版の commit で releases/unreleased の断片を消す', files(head).includes('releases/unreleased/test-change.json') && !fs.existsSync(path.join(work, 'releases', 'unreleased', 'test-change.json')) && untouched(), `${files(head)}\n${r.out}`);
      t.ok('origin に届いた版上げ commit（0.1.0 を含む 1 つ前も）が押し流されない', git(origin, 'rev-parse', 'release/0.1.1~1') === git(work, 'rev-parse', 'v0.1.0^{commit}'));
    }

    // 失敗したら元に戻す: 前の版と同じ原稿は release:prepare の検査（--require-new-notes）で落ちる
    {
      startBranch('0.1.2');
      const headBefore = git(work, 'rev-parse', 'HEAD');
      fs.writeFileSync(path.join(work, 'releases', '0.1.2.json'), notes('0.1.2', { title: '0.1.1 の見出し', sections: [{ title: '変わったこと', items: ['0.1.1 で変わったこと'] }] }));
      const r = bump(['0.1.2', '--stable', '--skip-checks', '--offline']);
      t.ok('前の版と同じ原稿は検査で落ち、版と生成物を元に戻す（commit もタグも作らない。手で書いた原稿は残す）', r.code === 1 && r.out.includes('元に戻した') && git(work, 'rev-parse', 'HEAD') === headBefore && sh('git', ['rev-parse', '-q', '--verify', 'refs/tags/v0.1.2'], work).code !== 0 && fs.readFileSync(path.join(work, 'package.json'), 'utf8') === PKG('0.1.1') && untouched(['?? releases/0.1.2.json']), `${r.code} ${r.out}`);
      fs.rmSync(path.join(work, 'releases', '0.1.2.json'));
    }

    // 人が正式版を明示すれば、同じ番号の先行版タグが無くても版上げできる。
    {
      const version = '0.2.0';
      startBranch(version);
      fs.writeFileSync(path.join(work, 'releases', `${version}.json`), notes(version));
      // 先行版の番号の起点（scripts/release-beta-base.json）。正式版の commit だけがこれを次の起点に書き換える
      fs.writeFileSync(path.join(work, 'scripts', 'release-beta-base.json'), JSON.stringify({ base: '0.1.2', anchor: 'v0.1.1', number: 4 }, null, 2) + '\n');
      git(work, 'add', '--', 'scripts/release-beta-base.json');
      git(work, 'commit', '-q', '-m', 'beta base');
      const r = bump([version, '--stable', '--offline', '--skip-checks']);
      t.ok('--stable 付きの正式版は版を更新し、正式版のタグを作る',
        r.code === 0 && untouched() && fs.readFileSync(path.join(work, 'package.json'), 'utf8') === PKG(version)
        && git(work, 'rev-parse', 'refs/tags/v0.2.0^{commit}') === git(work, 'rev-parse', 'HEAD'), r.out);
      t.ok('正式版の commit は次の番号に進め、main の起点を保つ',
        JSON.stringify(JSON.parse(fs.readFileSync(path.join(work, 'scripts', 'release-beta-base.json'), 'utf8'))) === JSON.stringify({ base: '0.2.1', anchor: 'v0.1.1', number: 4 })
        && files('HEAD').includes('scripts/release-beta-base.json') && releaseCommitParent(git(work, 'rev-parse', 'HEAD'), work) !== null);
    }

    // α の試験用に、前の正式版までを main に反映した状態を作る。
    startBranch('0.3.0');
    fs.writeFileSync(path.join(work, 'releases', '0.3.0.json'), notes('0.3.0'));
    const pushedStable = bump(['0.3.0', '--stable', '--skip-checks', '--push']);
    t.ok('正式版を送っても main は動かない', pushedStable.code === 0 && git(origin, 'rev-parse', 'main') === baseSha, pushedStable.out);
    git(work, 'checkout', '-q', 'main');
    git(work, 'merge', '--ff-only', 'release/0.3.0');
    git(work, 'push', '-q', 'origin', 'main');
    // α: 統合ブランチ（integ/*）の上でだけ打てる。タグは alpha-v<版>。main の正式版は、統合のあとどの α より新しくする
    {
      const mainTip = git(work, 'rev-parse', 'HEAD');   // 0.3.0（origin/main と同じ）
      const pkgNow = () => fs.readFileSync(path.join(work, 'package.json'), 'utf8');
      const stop = (label, r, needle, version = '0.3.0') => t.ok(`α の前提: ${label}は止まる（終了コード 1・何も書かない）`, r.code === 1 && r.out.includes(needle) && pkgNow() === PKG(version), `${r.code} ${r.out}`);
      stop('main の上で α', bump(['0.3.1-alpha.1', '--dry-run']), '統合ブランチ（integ/*）');
      git(work, 'checkout', '-q', '-b', 'integ/a', 'main');
      fs.writeFileSync(path.join(work, 'alpha.txt'), 'alpha\n');
      git(work, 'add', '--', 'alpha.txt');
      git(work, 'commit', '-q', '-m', 'feature alpha');
      git(work, 'push', '-q', '-u', 'origin', 'integ/a');
      const integTip = git(work, 'rev-parse', 'HEAD');
      stop('統合ブランチの上で正式版', bump(['0.3.1', '--stable', '--dry-run']), 'release/0.3.1');
      stop('X.Y.Z が β・安定版の最新（0.3.0）と同じ', bump(['0.3.0-alpha.1', '--dry-run']), '0.3.1-alpha.1');
      git(work, 'checkout', '-q', '-b', 'integ/local');
      stop('origin に無い統合ブランチ', bump(['0.3.1-alpha.1', '--dry-run']), 'origin に integ/local が無い');
      git(work, 'checkout', '-q', '-b', 'integ/old', 'main~1');   // 0.3.0 の版上げの前（版は 0.2.0）
      stop('origin/main を含まない統合ブランチ', bump(['0.3.1-alpha.1', '--dry-run']), 'origin/main を含んでいない', '0.2.0');
      git(work, 'checkout', '-q', 'integ/a');
      git(work, 'branch', '-q', '-D', 'integ/local', 'integ/old');

      // 形式の番号（DATA_SCHEMA）を統合ブランチで上げたら止める。形式を上げる変更は先に main へ入れて β で出す
      git(work, 'checkout', '-q', '-b', 'integ/schema', 'integ/a');
      fs.writeFileSync(path.join(work, 'core', 'data-schema.mjs'), 'export const DATA_SCHEMA = 7;\n');
      git(work, 'commit', '-q', '-am', 'schema up');
      git(work, 'push', '-q', '-u', 'origin', 'integ/schema');
      const schemaTip = git(work, 'rev-parse', 'HEAD');
      stop('形式の番号（DATA_SCHEMA）が origin/main より上', bump(['0.3.1-alpha.1', '--dry-run']), '形式を上げる変更は先に main へ入れる');
      git(work, 'checkout', '-q', 'integ/a');

      // 公開の CI（source ジョブ）が使う CLI: タグが --sha を指し、形式の番号が main を超えず、GitHub の守りがあるときだけ 0。
      // GitHub の API は手元の偽の応答（GITHUB_API_URL）。同期の spawn だと同じプロセスの偽の応答が返せないので、ここは非同期で起こす
      {
        let shape = RULESETS_INSTALLED;
        const seen = [];
        const server = http.createServer((req, res) => {
          seen.push(req.headers.authorization);
          const m = /^\/repos\/o\/r\/rulesets(?:\/(\d+))?(?:\?.*)?$/.exec(req.url);
          if (shape === 'error' || !m) { res.writeHead(shape === 'error' ? 500 : 404); res.end('{}'); return; }
          const body = m[1] ? shape.find((x) => String(x.id) === m[1]) : shape.map(({ id, name, target, enforcement }) => ({ id, name, target, enforcement }));
          res.writeHead(body ? 200 : 404, { 'content-type': 'application/json' });
          res.end(JSON.stringify(body ?? {}));
        });
        await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
        const guardEnv = { ...env, GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`, GITHUB_TOKEN: 'test-token' };
        const guard = (args) => new Promise((resolve) => {
          const c = spawn(process.execPath, ['scripts/release-alpha-guard.mjs', ...args], { cwd: work, env: guardEnv, windowsHide: true });
          let out = '';
          c.stdout.on('data', (d) => { out += d; });
          c.stderr.on('data', (d) => { out += d; });
          c.on('close', (code) => resolve({ code, out }));
        });
        try {
          git(work, 'tag', 'alpha-v0.3.1-alpha.9', integTip);
          git(work, 'tag', 'alpha-v0.3.1-alpha.8', schemaTip);
          const args = (tagName, sha) => ['--tag', tagName, '--sha', sha, '--repo', 'o/r', '--base', 'origin/main'];
          const ok = await guard(args('alpha-v0.3.1-alpha.9', integTip));
          t.ok('α の確かめ（CLI）: 入れた形の守りがあり、形式の番号が main と同じなら通る（終了コード 0・読むだけの token を送る）', ok.code === 0 && ok.out.includes('α の確かめは通った') && seen.length > 0 && seen.every((a) => a === 'Bearer test-token'), `${ok.code} ${ok.out}`);
          const schema = await guard(args('alpha-v0.3.1-alpha.8', schemaTip));
          t.ok('α の確かめ（CLI）: 形式の番号が main より上なら止める（終了コード 1）', schema.code === 1 && schema.out.includes(FORMAT_RULE) && schema.out.includes('DATA_SCHEMA'), `${schema.code} ${schema.out}`);
          const moved = await guard(args('alpha-v0.3.1-alpha.9', schemaTip));
          t.ok('α の確かめ（CLI）: タグが --sha を指していなければ止める', moved.code === 1 && moved.out.includes('を指していない'), `${moved.code} ${moved.out}`);
          shape = RULESETS_BEFORE;
          const unprotected = await guard(args('alpha-v0.3.1-alpha.9', integTip));
          t.ok('α の確かめ（CLI）: 入れる前の守り（main と v* だけ）では止め、alpha-v* と integ/* の足りない物を出す', unprotected.code === 1 && unprotected.out.includes('alpha-v*') && unprotected.out.includes('integ/*'), `${unprotected.code} ${unprotected.out}`);
          shape = 'error';
          const down = await guard(args('alpha-v0.3.1-alpha.9', integTip));
          t.ok('α の確かめ（CLI）: GitHub の守りを読めなければ止める（確かめられないまま出さない）', down.code === 1 && down.out.includes('守りを読めない'), `${down.code} ${down.out}`);
          const bad = await guard(['--tag', 'v0.3.1', '--sha', integTip, '--repo', 'o/r']);
          t.ok('α の確かめ（CLI）: α でないタグなど、引数が不正なら終了コード 2', bad.code === 2, `${bad.code} ${bad.out}`);
        } finally {
          await new Promise((resolve) => server.close(resolve));
          git(work, 'tag', '-d', 'alpha-v0.3.1-alpha.9', 'alpha-v0.3.1-alpha.8');
        }
      }
      git(work, 'branch', '-q', '-D', 'integ/schema');
      git(work, 'push', '-q', 'origin', '--delete', 'integ/schema');

      // 通る（push しない）: 統合ブランチに版の commit とタグ alpha-v<版>。送る命令と公開を起こす命令を出す
      const alphaNotes = () => fs.writeFileSync(path.join(work, 'releases', '0.3.1-alpha.1.json'), notes('0.3.1-alpha.1'));
      alphaNotes();
      const r = bump(['0.3.1-alpha.1', '--skip-checks']);
      const head = git(work, 'rev-parse', 'HEAD');
      t.ok('α: 統合ブランチに 5 ファイルだけの commit とタグ alpha-v<版>（v<版> は作らない）', r.code === 0 && git(work, 'rev-parse', 'HEAD~1') === integTip && files(head).join() === ['package-lock.json', 'package.json', 'releases/0.3.1-alpha.1.json', 'web/release-info-full.json', 'web/release-info.json'].join() && git(work, 'rev-parse', 'alpha-v0.3.1-alpha.1^{commit}') === head && sh('git', ['rev-parse', '-q', '--verify', 'refs/tags/v0.3.1-alpha.1'], work).code !== 0 && untouched(), `${r.code} ${r.out}`);
      t.ok('α: タグの全統合試験と文書検査の省略を案内する', r.out.includes('タグの commit で全統合試験を実行する') && r.out.includes('α は飛ばす'), r.out);
      t.ok('α: 形式の番号が origin/main と同じなら通ると知らせ、origin が GitHub でなければ GitHub の守りの確かめは飛ばす', r.out.includes('origin/main を超えていない') && r.out.includes('GitHub の守りの確かめは飛ばす'), r.out);
      t.ok('α を push しないときは、統合ブランチとタグを送る命令・公開を起こす命令・やめる手順を出す（origin は動かない）', r.out.includes('git push --atomic origin integ/a alpha-v0.3.1-alpha.1') && r.out.includes('gh workflow run evaluation-release.yml --ref main -f tag=alpha-v0.3.1-alpha.1') && r.out.includes('git reset --hard origin/integ/a') && git(origin, 'rev-parse', 'integ/a') === integTip && git(origin, 'rev-parse', 'main') === mainTip, r.out);
      const web = JSON.parse(fs.readFileSync(path.join(work, 'web', 'release-info.json'), 'utf8'));
      t.ok('α の画面のノートは α の版を先頭に、β の原稿も持つ', web.version === '0.3.1-alpha.1' && web.releases[0].version === '0.3.1-alpha.1' && web.releases.some((x) => x.version === '0.3.0'));

      // --push: 統合ブランチとタグが一緒に届く。origin が GitHub でないので公開は起こさず、起こす命令を出して 1
      git(work, 'tag', '-d', 'alpha-v0.3.1-alpha.1');
      git(work, 'reset', '-q', '--hard', 'origin/integ/a');
      alphaNotes();
      const pushed = bump(['0.3.1-alpha.1', '--skip-checks', '--push']);
      const pushedHead = git(work, 'rev-parse', 'HEAD');
      t.ok('α --push: 統合ブランチとタグ alpha-v<版> が origin に一緒に届き、main は動かない', git(origin, 'rev-parse', 'integ/a') === pushedHead && git(origin, 'rev-parse', 'alpha-v0.3.1-alpha.1^{commit}') === pushedHead && git(origin, 'rev-parse', 'main') === mainTip && pushed.out.includes('git push --atomic origin integ/a alpha-v0.3.1-alpha.1'), pushed.out);
      t.ok('α --push: origin が GitHub でなければ公開を起こさず、起こす命令を出して終了コード 1', pushed.code === 1 && pushed.out.includes('GitHub でない') && pushed.out.includes('gh workflow run evaluation-release.yml --ref main -f tag=alpha-v0.3.1-alpha.1'), `${pushed.code} ${pushed.out}`);

      // α の原稿は正式版の画面に出さない。
      git(work, 'checkout', '-q', '-b', 'release/0.3.1');
      const low = bump(['0.3.0', '--stable', '--skip-checks']);
      t.ok('統合のあとの正式版が α（0.3.1-alpha.1）より古いと止まり、版を変えない', low.code === 1 && low.out.includes('0.3.1-alpha.1') && low.out.includes('新しくない') && git(work, 'rev-parse', 'HEAD') === pushedHead, `${low.code} ${low.out}`);
      fs.writeFileSync(path.join(work, 'releases', '0.3.1.json'), notes('0.3.1'));
      const merged = bump(['0.3.1', '--stable', '--skip-checks', '--offline']);
      const betaWeb = JSON.parse(fs.readFileSync(path.join(work, 'web', 'release-info.json'), 'utf8'));
      t.ok('統合のあとの正式版（0.3.1）は通り、タグは v<版>。画面のノートに α の原稿は出ない', merged.code === 0 && git(work, 'rev-parse', 'HEAD~1') === pushedHead && git(work, 'rev-parse', 'v0.3.1^{commit}') === git(work, 'rev-parse', 'HEAD') && betaWeb.version === '0.3.1' && !betaWeb.releases.some((x) => x.version.includes('alpha')) && betaWeb.releases.some((x) => x.version === '0.3.0'), `${merged.code} ${merged.out}`);
    }
    // main と正式版を分けたまま、実際の git と偽の merge queue の応答で往復する。
    git(work, 'checkout', '-q', 'main');
    const commit = message => {
      git(work, 'add', '-A');
      git(work, 'commit', '-q', '-m', message);
      git(work, 'push', '-q', 'origin', 'HEAD');
      return git(work, 'rev-parse', 'HEAD');
    };
    fs.mkdirSync(path.join(work, 'releases/unreleased'), { recursive: true });
    const fragment = file => path.join(work, 'releases/unreleased', file + '.json');
    fs.writeFileSync(fragment('used'), '{"visible":false}');
    fs.writeFileSync(fragment('edited'), '{"visible":false}');
    const green = commit('candidate');
    const driver = path.join(work, 'temporary', 'branch.mjs');
    fs.writeFileSync(driver, `
      import { cut, restore } from '../scripts/release-branch.mjs';
      import { planBeta } from '../scripts/release-version.mjs';
      const [cmd, version, sha] = process.argv.slice(2);
      const repository = { full_name: 'o/r' };
      const run = { id: 1, run_attempt: 1, event: 'merge_group', status: 'completed', conclusion: 'success',
        head_branch: 'gh-readonly-queue/main/pr-1-${green}', path: '.github/workflows/test.yml',
        repository, head_repository: repository, head_sha: '${green}' };
      const rules = ${JSON.stringify(ruleset(1, 'stable', 'branch', ['refs/heads/release/*'], ['creation', ...BRANCH_RULES]))};
      const api = p => {
        if (p.includes('rulesets/1')) return rules;
        if (p.includes('rulesets?')) return [rules];
        if (p.endsWith('/branches/main')) return { commit: { sha: run.head_sha } };
        if (p.includes('/jobs?')) return { jobs: ['decision-ledger', 'ui', 'test-summary', 'test (1)', 'browser (1)', 'safe-storage (1)', 'windows-installers']
          .map(name => ({ ...run, run_id: run.id, name })) };
        return { workflow_runs: [run] };
      };
      if (cmd === 'cut') await cut(version, sha, { api, repo: 'o/r' });
      if (cmd === 'restore') restore(version);
      if (cmd === 'plan') console.log(planBeta({ sha }).tag);
    `);
    const branch = (...args) => sh(process.execPath, [driver, ...args], work);
    const check = (tag, sha) => sh(process.execPath, ['scripts/release-branch.mjs', 'check', tag, sha], work);
    const red = branch('cut', '0.4.0', git(work, 'rev-parse', 'main^'));
    t.ok('全統合試験の成功が無い commit は切れない', red.code !== 0 && red.out.includes('merge_group'), red.out);
    const cut = branch('cut', '0.4.0');
    t.ok('最新の緑から切る', cut.code === 0 && git(origin, 'rev-parse', 'release/0.4.0') === green, cut.out);
    t.ok('先に計画した古い β の公開を止める', check('v0.3.1-beta.9', green).code !== 0);
    fs.writeFileSync(fragment('later'), '{"visible":false}');
    fs.writeFileSync(fragment('edited'), '{ "visible": false }');
    fs.writeFileSync(path.join(work, 'core/new.mjs'), '// main');
    const ahead = commit('main only');
    const beta = branch('plan', '-', ahead);
    t.ok('切った後の β は次の版', /^v0\.4\.1-beta\.\d+$/.test(beta.stdout) && check(beta.stdout, ahead).code === 0, beta.out);
    git(work, 'tag', beta.stdout, ahead);
    fs.writeFileSync(path.join(work, 'core/fix.mjs'), '// fix');
    const fix = commit('fix on main');
    git(work, 'checkout', '-q', 'release/0.4.0');
    git(work, 'cherry-pick', '-x', fix);
    git(work, 'push', '-q', 'origin', 'HEAD');
    fs.writeFileSync(path.join(work, 'releases/0.4.0.json'), notes('0.4.0'));
    const released = bump(['0.4.0', '--stable', '--consume-notes-fragments', '--skip-checks', '--push']);
    const tip = git(work, 'rev-parse', 'HEAD');
    t.ok('修正を含む専用ブランチだけから公開', released.code === 0 && check('v0.4.0', tip).code === 0
      && check('v0.4.0', fix).code !== 0 && check('v0.4.1', tip).code !== 0 && check(beta.stdout, tip).code !== 0, released.out);
    git(work, 'checkout', '-q', 'main');
    const blocked = branch('cut', '0.4.1');
    t.ok('未反映の版があれば次を切らない', blocked.code !== 0 && blocked.out.includes('main に戻して'), blocked.out);
    const restored = branch('restore', '0.4.0');
    t.ok('消費済みだけを消し、追加と編集を残す', restored.code === 0 && !fs.existsSync(fragment('used'))
      && fs.existsSync(fragment('later')) && fs.existsSync(fragment('edited'))
      && fs.readFileSync(path.join(work, 'package.json'), 'utf8') === PKG('0.4.0'), restored.out);
    const { fragments, errors } = readFragments(work);
    t.ok('反映で足した断片は、リリースノートの検査を通る', !errors.length && fragments.some(f => f.file.includes('/restore-')), errors.join('\n'));
    const after = commit('restore');
    const next = branch('plan', '-', after);
    t.ok('正式版タグが祖先でなくても β の番号が進む', next.stdout.startsWith('v0.4.1-beta.')
      && Number(next.stdout.split('.').at(-1)) > Number(beta.stdout.split('.').at(-1))
      && sh('git', ['merge-base', '--is-ancestor', tip, after], work).code === 1, next.out);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
