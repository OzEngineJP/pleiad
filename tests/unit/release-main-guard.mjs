// main に入る版が α でないことの確かめ（scripts/release-main-guard.mjs、docs/desktop-releases.md「α 版」）。
//   - 4 ファイル（package.json・package-lock.json・web/release-info.json・web/release-info-full.json）のどれかに α の版が入っていれば止める
//   - test.yml は、base が main の PR・main 向けの merge_group・main への push のときだけ呼ぶ（統合ブランチ自身の PR は呼ばない）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { mainAlphaErrors } from '../../scripts/release-main-guard.mjs';

export const name = 'release-main-guard';
export const title = 'main に入る版が α のままなら止める（統合ブランチ自身の CI は呼ばない）';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const GUARD = path.join(ROOT, 'scripts', 'release-main-guard.mjs');

const lock = (v) => ({ name: 'x', version: v, packages: { '': { name: 'x', version: v } } });
const info = (v, ...others) => ({ version: v, releases: [v, ...others].map((version) => ({ version })) });
const beta = { pkg: { version: '0.49.1-beta.1' }, lock: lock('0.49.1-beta.1'), info: info('0.49.1-beta.1', '0.49.0-beta.6') };

export default async function (t) {
  t.ok('β の版で揃った 4 ファイルは通る（安定版も）', mainAlphaErrors(beta).length === 0 && mainAlphaErrors({ pkg: { version: '1.0.0' }, lock: lock('1.0.0'), info: info('1.0.0') }).length === 0);
  const alphaPkg = mainAlphaErrors({ ...beta, pkg: { version: '0.49.1-alpha.1' } });
  t.ok('package.json の版が α なら止める', alphaPkg.length > 0 && alphaPkg[0].includes('package.json') && alphaPkg[0].includes('0.49.1-alpha.1'), alphaPkg.join(' | '));
  t.ok('package-lock.json の版が α（ルートでも packages[""] でも）なら止める',
    mainAlphaErrors({ ...beta, lock: lock('0.49.1-alpha.1') }).length > 0 && mainAlphaErrors({ ...beta, lock: { version: '0.49.1-beta.1', packages: { '': { version: '0.49.1-alpha.1' } } } }).length > 0);
  t.ok('web/release-info.json の先頭が α なら止める', mainAlphaErrors({ ...beta, info: info('0.49.1-alpha.1', '0.49.0-beta.6') }).some((e) => e.includes('release-info')));
  const leftover = mainAlphaErrors({ ...beta, info: info('0.49.1-beta.1', '0.49.1-alpha.2', '0.49.0-beta.6') });
  t.ok('web/release-info.json の中に α の原稿が残っていれば、版が β でも止める', leftover.some((e) => e.includes('0.49.1-alpha.2')), leftover.join(' | '));
  t.ok('無いファイル（lock・info が null）は見ない', mainAlphaErrors({ pkg: { version: '0.49.1-beta.1' }, lock: null, info: null }).length === 0);

  // CLI: 一時の作業場所に 3 ファイルを置いて走らせる（main の形は 0、統合ブランチの形は 1）
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'main-guard-'));
  try {
    fs.mkdirSync(path.join(work, 'web'));
    const put = ({ pkg, lock: l, info: i }) => {
      fs.writeFileSync(path.join(work, 'package.json'), JSON.stringify(pkg));
      fs.writeFileSync(path.join(work, 'package-lock.json'), JSON.stringify(l));
      fs.writeFileSync(path.join(work, 'web', 'release-info.json'), JSON.stringify(i));
      fs.writeFileSync(path.join(work, 'web', 'release-info-full.json'), JSON.stringify(i));
    };
    const run = () => spawnSync(process.execPath, [GUARD, '--root', work], { encoding: 'utf8', windowsHide: true });
    put(beta);
    const ok = run();
    t.ok('CLI: main の形（β の版）は終了コード 0', ok.status === 0 && ok.stdout.includes('α ではありません'), `${ok.status} ${ok.stdout}${ok.stderr}`);
    put({ pkg: { version: '0.49.1-alpha.1' }, lock: lock('0.49.1-alpha.1'), info: info('0.49.1-alpha.1', '0.49.0-beta.6'), fullInfo: info('0.49.1-alpha.1', '0.49.0-beta.6') });
    const bad = run();
    t.ok('CLI: 統合ブランチの形（α の版）は終了コード 1 で、::error:: に 4 ファイルと直し方を出す',
      bad.status === 1 && ['package.json', 'package-lock.json', 'release-info.json', 'release-info-full.json', 'main 側'].every((s) => bad.stderr.includes(s)) && bad.stderr.includes('::error::'), `${bad.status} ${bad.stderr}`);
  } finally { fs.rmSync(work, { recursive: true, force: true }); }

  // 実物のこのリポジトリ: 今の版がどうであれ CLI が読める（α なら止め、そうでなければ通す）。判定は mainAlphaErrors と一致する
  const here = spawnSync(process.execPath, [GUARD], { encoding: 'utf8', cwd: ROOT, windowsHide: true });
  const readHere = (f) => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8')); } catch { return null; } };
  const expected = mainAlphaErrors({ pkg: readHere('package.json'), lock: readHere('package-lock.json'), info: readHere('web/release-info.json'), fullInfo: readHere('web/release-info-full.json') }).length ? 1 : 0;
  t.ok('実物のリポジトリ: CLI の終了コードは mainAlphaErrors と一致する', here.status === expected, `${here.status} ${here.stderr}`);

  // test.yml: decision-ledger の中の 1 ステップ。main への push・base が main の PR・main 向けの merge_group だけで走る（統合ブランチ宛て・手動・定期は飛ばす）
  const yml = parse(fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'test.yml'), 'utf8'));
  const step = yml.jobs['decision-ledger'].steps.find((s) => s.run === 'node scripts/release-main-guard.mjs');
  t.ok('test.yml の decision-ledger がこのスクリプトを呼ぶ', Boolean(step));
  const cond = step?.if ?? '';
  // GitHub の式は、無いプロパティ（push の github.event.merge_group など）を null として読み、例外にしない。JS でも同じに読むため、github から辿る . を ?. にする
  const expr = cond.replace(/\bgithub((?:\.[A-Za-z_][A-Za-z0-9_]*)+)/g, (_, chain) => `github${chain.replaceAll('.', '?.')}`);
  const skips = (ctx) => !new Function('github', `return ${expr};`)(ctx);
  t.ok('条件: main への push と、base が main の PR では走る', !skips({ event_name: 'push', ref: 'refs/heads/main', base_ref: '', event: {} }) && !skips({ event_name: 'pull_request', base_ref: 'main', event: {} }), cond);
  t.ok('条件: main 向けの merge_group では走り、統合ブランチ向けの merge_group では飛ばす',
    !skips({ event_name: 'merge_group', ref: 'refs/heads/gh-readonly-queue/main/pr-1-abc', base_ref: '', event: { merge_group: { base_ref: 'refs/heads/main' } } })
      && skips({ event_name: 'merge_group', ref: 'refs/heads/gh-readonly-queue/integ/stage2/pr-1-abc', base_ref: '', event: { merge_group: { base_ref: 'refs/heads/integ/stage2' } } }), cond);
  t.ok('条件: 統合ブランチへの push・base が integ/* の PR・手動・定期では飛ばす（統合ブランチ自身の CI を落とさない）',
    skips({ event_name: 'push', ref: 'refs/heads/integ/stage2', base_ref: '', event: {} }) && skips({ event_name: 'pull_request', base_ref: 'integ/stage2-beta1', event: {} }) && skips({ event_name: 'workflow_dispatch', base_ref: '', event: {} }) && skips({ event_name: 'schedule', base_ref: '', event: {} }), cond);
  // α のタグ（alpha-v…）の push でも test.yml は回る（release の ci-gate が使い回す）。その commit は α の版を持つので、ここは飛ばす
  t.ok('条件: α のタグの push（統合ブランチの commit）では飛ばす（α の版を持つ commit を落とさない）', skips({ event_name: 'push', ref: 'refs/tags/alpha-v0.49.1-alpha.1', base_ref: '', event: {} }), cond);
  t.ok('push は main と統合ブランチ（integ/*）の 2 つだけで起動する', JSON.stringify(yml.on.push.branches) === JSON.stringify(['main', 'integ/*']), JSON.stringify(yml.on.push.branches));
  t.ok('α のリリース（evaluation-release.yml）はこの確かめを呼ばない', !fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'evaluation-release.yml'), 'utf8').includes('release-main-guard'));
}
