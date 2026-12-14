// main に入る版が α でないことの確かめ（docs/desktop-releases.md「α 版」の「統合ブランチを main に入れる」）。
// 統合ブランチ（integ/*）の package.json・package-lock.json・web/release-info.json・web/release-info-full.json は α の版になっている。main の β の版と衝突して
// 統合ブランチ側を取ると、main が α の版のまま残る。この 4 つを読み、α の版が入っていれば止める（依存は node の組み込みと release-channel だけ）。
//   node scripts/release-main-guard.mjs [--root <dir>]
// 終了コード: 0 通った / 1 止めた。test.yml が、base が main の PR と main 向けの merge_group のときだけ呼ぶ（統合ブランチ自身の CI と α のリリースは呼ばない）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import releaseChannel from '../desktop/release-channel.cjs';

const isAlpha = (version) => releaseChannel.releaseKind(version) === 'alpha';

/** 4 つのファイルの中身（読んで JSON にしたもの。無ければ null）から、止める理由の一覧を返す（空なら通る） */
export function mainAlphaErrors({ pkg, lock, info, fullInfo }) {
  const errors = [];
  if (isAlpha(pkg?.version)) errors.push(`package.json の版が α です（${pkg.version}）`);
  if (lock && (isAlpha(lock.version) || isAlpha(lock.packages?.['']?.version))) errors.push(`package-lock.json の版が α です（${lock.version} / ${lock.packages?.['']?.version}）`);
  for (const [file, value] of [['web/release-info.json', info], ['web/release-info-full.json', fullInfo]]) {
    if (!value) continue;
    const alphas = [value.version, ...(value.releases ?? []).map((r) => r?.version)].filter(isAlpha);
    if (alphas.length) errors.push(`${file} に α の版が入っています（${[...new Set(alphas)].join(', ')}）`);
  }
  if (errors.length) errors.push('統合ブランチを main に入れるときは、この 4 ファイルは main 側を取り、npm run release:prepare などで作り直す（docs/desktop-releases.md「α 版」）');
  return errors;
}

const readJson = (root, file) => {
  try { return JSON.parse(fs.readFileSync(path.join(root, file), 'utf8')); } catch { return null; }
};

export function cli(argv) {
  const at = argv.indexOf('--root');
  const root = at >= 0 ? path.resolve(argv[at + 1] ?? '.') : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const pkg = readJson(root, 'package.json');
  if (!pkg) { console.error('package.json を読めません'); return 1; }
  const errors = mainAlphaErrors({ pkg, lock: readJson(root, 'package-lock.json'), info: readJson(root, 'web/release-info.json'), fullInfo: readJson(root, 'web/release-info-full.json') });
  for (const e of errors) console.error(`::error::${e}`);
  if (!errors.length) console.log(`main に入る版は α ではありません（${pkg.version}）`);
  return errors.length ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(cli(process.argv.slice(2)));
