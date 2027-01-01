// PR の速い検査: 出荷物を変える PR に、リリースノート断片（releases/unreleased/*.json）か「見える変更なし」の印があることを確かめる（依存の欄だけの変更、つまり package.json の依存の欄と package-lock.json だけの変更を除く）。
//   node tests/lint-release-notes.mjs <base-sha> [head-sha]
//   node tests/lint-release-notes.mjs --staged   コミット前は追加した断片の形だけを index の内容で確かめる
import './lib/source-read-guard.cjs';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { isDependencyOnlyChange, isShippingPath, NEW_FRAGMENT_EXAMPLE, readFragments, UNRELEASED_DIR, validateNewFragment } from '../scripts/release-notes-fragments.mjs';

const [base, head = 'HEAD'] = process.argv.slice(2);
const staged = base === '--staged' && process.argv.length === 3;
if (!staged && (!/^[0-9a-f]{40}$/.test(base ?? '') || !(head === 'HEAD' || /^[0-9a-f]{40}$/.test(head)))) {
  console.error('usage: node tests/lint-release-notes.mjs --staged | <base-sha-40hex> [head-sha-40hex|HEAD]');
  process.exit(2);
}
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' });
const range = staged ? ['--cached', '--', `:(glob)${UNRELEASED_DIR}/*.json`] : [base, head, '--'];
const rows = git('diff', '--no-renames', '--name-status', '-z', ...range).split('\0').filter(Boolean);
const changed = [];
for (let i = 0; i + 1 < rows.length; i += 2) changed.push({ status: rows[i], file: rows[i + 1] });
const added = changed.filter((c) => c.status === 'A' && c.file.startsWith(`${UNRELEASED_DIR}/`) && c.file.endsWith('.json'));
const readAt = (file, side) => {
  const rev = staged ? '' : side === 'base' ? base : head;
  try { return git('show', `${rev}:${file}`); } catch { return null; }
};

function failOnErrors(errors) {
  if (!errors.length) return;
  console.error([...new Set(errors)].map((e) => `- ${e}`).join('\n'));
  process.exit(1);
}

const errors = [];
for (const { file } of added) {
  const text = readAt(file, 'head');
  if (text === null) errors.push(`${file}: 足された断片を ${staged ? 'index' : head} から読めない`);
  else errors.push(...validateNewFragment(file, text));
}
if (errors.length) errors.unshift(`新しい断片は ${NEW_FRAGMENT_EXAMPLE} の形にする`);
if (staged) {
  failOnErrors(errors);
  process.exit(0);
}

const shipping = changed.filter((c) => isShippingPath(c.file));
const fragmentTouched = added.length > 0;
const dependencyOnly = isDependencyOnlyChange(changed.map((c) => c.file), readAt);
if (shipping.length && !fragmentTouched && !dependencyOnly) {
  errors.push([
    '出荷物（アプリに入るコード）を変える PR には、リリースノート断片が要る。',
    `${UNRELEASED_DIR}/<この PR だけの名前>.json を足す。`,
    `利用者に見える変更なら ${NEW_FRAGMENT_EXAMPLE}（items は 1〜2 行。section は「新機能」「改善」「不具合の修正」）。`,
    '見えない変更なら { "visible": false } だけを書く。対象: ' + shipping.slice(0, 8).map((c) => c.file).join(', ') + (shipping.length > 8 ? ' ほか' : ''),
  ].join('\n'));
}
const { errors: fragmentErrors } = readFragments(process.cwd());
errors.push(...fragmentErrors);

// 公開の集約は *.json だけを読む。それ以外のファイルを置いても断片にはならないので、ここで止める
const dir = path.join(process.cwd(), ...UNRELEASED_DIR.split('/'));
if (fs.existsSync(dir)) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) errors.push(`${UNRELEASED_DIR}/${entry.name}: 断片は *.json だけにする`);
  }
}
failOnErrors(errors);
if (!shipping.length) console.log('release-notes: 出荷物の変更は無い');
else if (fragmentTouched) console.log(`release-notes: 出荷物の変更 ${shipping.length} 件に断片がある`);
else console.log('release-notes: 依存の欄だけの変更（package.json の依存の欄・package-lock.json）なので断片は要らない');
