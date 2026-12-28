// node tests/lint-browser-ci.mjs
import './lib/source-read-guard.cjs';
import fs from 'node:fs';
import { parse } from 'yaml';
import weights from './browser-ci.json' with { type: 'json' };
import pr from './browser-pr.json' with { type: 'json' };

const read = file => fs.readFileSync(file, 'utf8');
const files = dir => fs.readdirSync(dir, { recursive: true }).map(f => f.replaceAll('\\', '/'));
const entries = new Set(files('tests/browser').filter(f =>
  !f.startsWith('fixtures/') && /\.[cm]?[jt]sx?$/.test(f)));
const registered = new Set();
// 未登録は全ワークフロー、一覧との重複は test.yml 内だけで調べる。
const testYmlFiles = new Set();
const runs = [];
const errors = [];
// GitHub の Linux ランナーに最初からある packages.microsoft.com の apt 配布元が 403 を返すと、apt-get update が落ちる（Playwright の --with-deps も同じ）。
// scripts/ci-install-chromium.mjs は、runner に足りない lib・フォントがあるときだけ apt を使うので、apt を使う step と同じに数える（使うのは composite action の中。下で確かめる）。
// apt を使う step は、同じジョブのそれより前の step で drop-microsoft-apt を使って、その配布元を外してからにする。
const DROP_APT = './.github/actions/drop-microsoft-apt';
const usesApt = run => /(^|[\s;&|(])(sudo\s+)?apt(-get)?\s|install-deps\b|--with-deps\b|ci-install-chromium\b/.test(run);
for (const workflow of files('.github/workflows').filter(f => /\.ya?ml$/.test(f))) {
  for (const [jobId, job] of Object.entries(parse(read('.github/workflows/' + workflow)).jobs)) {
    const steps = job.steps ?? [];
    steps.forEach((step, index) => {
      if (!step.run || !usesApt(step.run.replace(/^\s*#.*$/gm, ''))) return;
      const guard = steps.slice(0, index).some(prior => prior.uses === DROP_APT && (prior.if === step.if || (prior.if === undefined && !/\b(always|failure|cancelled)\(\)/.test(String(step.if ?? '')))));
      if (!guard) errors.push(workflow + ' の ' + jobId + ' は apt を使う step の前に ' + DROP_APT + '（packages.microsoft.com の配布元を外す。apt の step と同じ if か、always()・failure()・cancelled() を使わないなら if なし）が要ります: ' + step.run.trim().split('\n')[0]);
    });
    for (const { run } of steps) {
      if (!run) continue;
      const command = run.replace(/^\s*#.*$/gm, '');
      runs.push(command);
      for (const [, file] of command.matchAll(/\bnode\s+tests\/browser\/([\w./-]+)/g)) {
        registered.add(file);
        if (workflow === 'test.yml') testYmlFiles.add(file);
      }
    }
  }
}
const commands = runs.join('\n');
// ui-perf の測定役は scripts/ 内にあり、試験からそのソースは読まない。
if (/\bnode scripts\/compare-react-perf\.mjs .*--shard\b/.test(commands)) {
  registered.add('react-migration-perf.mjs');
}
if (commands.includes('npm run test:web') && /vitest run --dir tests\/browser\b/.test(JSON.parse(read('package.json')).scripts['test:web'])) {
  for (const file of entries) if (/\.(test|spec)\.[cm]?[jt]sx?$/.test(file)) registered.add(file);
}

const dropApt = read(DROP_APT.slice(2) + '/action.yml');
if (!dropApt.includes('packages.microsoft.com') || !dropApt.includes('/etc/apt/sources.list.d') || !/runner\.os == 'Linux'/.test(dropApt)) {
  errors.push(DROP_APT + ' は Linux だけで、/etc/apt/sources.list.d の中の packages.microsoft.com を含むファイルを外す必要があります');
}
// Chromium は test.yml の全ジョブがこの composite action で入れる。中で apt を使うので、script の前に drop-microsoft-apt を呼び、.deb を cache に置く必要がある。
const INSTALL_CHROMIUM = './.github/actions/install-chromium';
const installSteps = parse(read(INSTALL_CHROMIUM.slice(2) + '/action.yml')).runs?.steps ?? [];
const scriptIndex = installSteps.findIndex(step => /ci-install-chromium\.mjs/.test(step.run ?? ''));
if (scriptIndex < 0) errors.push(INSTALL_CHROMIUM + ' は scripts/ci-install-chromium.mjs を呼ぶ step が要ります');
else if (!installSteps.slice(0, scriptIndex).some(step => step.uses === DROP_APT)) errors.push(INSTALL_CHROMIUM + ' は script の前に ' + DROP_APT + ' が要ります');
if (!installSteps.some(step => /^actions\/cache@/.test(step.uses ?? ''))) errors.push(INSTALL_CHROMIUM + ' は apt の .deb を actions/cache に置く step が要ります');
const jobs = parse(read('.github/workflows/test.yml')).jobs;
for (const [jobId, job] of Object.entries(jobs)) {
  for (const step of job.steps ?? []) {
    if (/ci-install-chromium\b|playwright-core\/cli\.js\s+install|--with-deps\b/.test(step.run ?? '')) errors.push('test.yml の ' + jobId + ' は Chromium を ' + INSTALL_CHROMIUM + ' で入れてください（直に入れると apt の遅い日に落ち、フォントも揃わない）');
  }
}
// 揺れで 1 本だけ落ちても赤にしないよう、どちらも --retry-failed 1（落ちたファイルだけを 1 回流し直す）で呼ぶ。
for (const [id, option, args] of [
  ['browser', '', '${{ matrix.shard }} ${{ strategy.job-total }} 2'],
  ['ui', '--list pr ', '1 1 3'],
]) {
  const job = jobs[id];
  const shards = job.strategy?.matrix?.shard;
  if (id === 'browser' ? !shards?.length || !shards.every((n, i) => n === i + 1) : job.strategy) {
    errors.push(id + ' の分割番号に重複または欠落があります');
  }
  const command = 'node tests/run-browser.mjs ' + option + '--retry-failed 1 "$1/$2"';
  if (!job.steps.some(step => {
    const lines = step.run?.split('\n').map(line => line.trim()) ?? [];
    return lines.includes('source tests/ci-parallel.sh') && lines.includes(command) && lines.includes('parallel_shards ' + args);
  })) errors.push('試験一覧を呼ぶジョブがありません ' + command);
}
for (const [file, entry] of [...Object.entries(weights), ...Object.entries(pr)]) {
  const seconds = entry?.seconds ?? entry;
  // run-browser は suite 指定なら tests/run.mjs 経由で tests/unit の試験を実行する。
  const unit = entry?.suite && file === entry.suite + '.mjs' && fs.existsSync('tests/unit/' + file);
  if (unit && read('tests/unit/' + file).includes('process.env.B1_BROWSER_TEST') && entry.env?.B1_BROWSER_TEST !== '1') {
    errors.push('ブラウザー試験を有効にする B1_BROWSER_TEST=1 がありません ' + file);
  }
  if ((!entries.has(file) && !unit) || !(Number.isFinite(seconds) && seconds > 0)) errors.push('ファイル名か秒数が不正 ' + file);
  if (testYmlFiles.has(file)) errors.push('test.yml 内で重複 ' + file);
  testYmlFiles.add(file);
  registered.add(file);
}

// 同名の実行役が読む .cjs と、その試験専用のデータ作成・書き込み・ページ用の補助。
for (const file of entries) {
  const owner = file.replace(/-(seed|writer)\.mjs$/, '.cjs');
  if (owner !== file && entries.has(owner)) entries.delete(file);
  if (!registered.has(file)) continue;
  const source = read('tests/browser/' + file);
  const expression = file.replace(/\.mjs$/, '.cjs');
  if (source.includes("'" + expression + "'") || source.includes("'./" + expression + "'")) registered.add(expression);
  for (const [, helper] of source.matchAll(/(?:^import .* from |new URL\()['"]\.\/([\w./-]+)['"]/gm)) {
    for (const suffix of ['', '.ts', '.tsx']) entries.delete(helper + suffix);
  }
}

for (const file of entries) {
  if (!registered.has(file)) errors.push('CI に未登録 ' + file);
}
if (errors.length) throw Error(errors.join('\n'));
console.log('ブラウザー試験はすべて CI に登録されています');
