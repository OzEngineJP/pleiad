// node tests/lint-browser-ci.mjs [PR の取り込み先の SHA]
import './lib/source-read-guard.cjs';
import { execFileSync } from 'node:child_process';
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
for (const workflow of files('.github/workflows').filter(f => /\.ya?ml$/.test(f))) {
  for (const job of Object.values(parse(read('.github/workflows/' + workflow)).jobs)) {
    for (const { run } of job.steps ?? []) {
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

const errors = [];
for (const option of ['', '--list pr ']) {
  const command = 'node tests/run-browser.mjs ' + option + '${{ matrix.shard }}/${{ strategy.job-total }}';
  if (!commands.split('\n').some(line => line.trim() === command)) errors.push('試験一覧を呼ぶジョブがありません ' + command);
}
for (const [file, entry] of [...Object.entries(weights), ...Object.entries(pr)]) {
  const seconds = entry?.seconds ?? entry;
  if (!entries.has(file) || !(Number.isFinite(seconds) && seconds > 0)) errors.push('ファイル名か秒数が不正 ' + file);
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

const baseline = 'tests/browser-ci-baseline.json';
const pending = JSON.parse(read(baseline));
const missing = new Set([...entries].filter(f => !registered.has(f)));
for (const file of pending) {
  if (!missing.delete(file)) errors.push('登録済み・削除済み・重複を baseline から除いてください ' + file);
}
for (const file of missing) errors.push('CI に未登録 ' + file);

// 導入時だけ比較元にファイルがない。
if (process.argv[2]) {
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
  const base = git('merge-base', process.argv[2], 'HEAD');
  if (git('ls-tree', '--name-only', base, '--', baseline)) {
    const previous = new Set(JSON.parse(git('show', base + ':' + baseline)));
    for (const file of pending) if (!previous.has(file)) errors.push('baseline に追加できません ' + file);
  }
}
if (errors.length) throw Error(errors.join('\n'));
console.log('ブラウザー試験の未登録は整理中の ' + pending.length + ' 本だけです');
