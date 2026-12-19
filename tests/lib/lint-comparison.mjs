import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { isCi } from './runner-plan.mjs';

const cwd = fileURLToPath(new URL('../../', import.meta.url));
const maxBuffer = 64 * 1024 * 1024;
export const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer });

export function comparisonRef(name) {
  if (isCi()) {
    const ref = process.env.PLEIAD_TEST_UI_LINT_BASE;
    if (!ref || /^0+$/.test(ref)) throw new Error(name + ': CI の比較元 PLEIAD_TEST_UI_LINT_BASE がありません');
    return git('rev-parse', '--verify', '--end-of-options', ref + '^{commit}').trim();
  }
  try {
    return git('merge-base', 'HEAD', 'origin/main').trim();
  } catch {
    console.warn(name + ': HEAD と origin/main の共通祖先を取得できないため、増加の検査をスキップしました');
    return null;
  }
}

// 対象ファイルだけを一括で読み、作業ツリーと同じ検出器に渡す。
export function comparisonSources(ref, dirs, include) {
  const files = git('ls-tree', '-rz', '--name-only', ref, '--', ...dirs).split('\0').filter(include);
  const blobs = execFileSync('git', ['cat-file', '--batch', '-z'], {
    cwd, input: files.map(file => ref + ':' + file + '\0').join(''), maxBuffer,
  });
  let offset = 0;
  return new Map(files.map(file => {
    const end = blobs.indexOf(10, offset);
    const header = /^[a-f\d]+ blob (\d+)$/.exec(blobs.toString('ascii', offset, end));
    if (!header) throw new Error('Missing source at ' + ref + ': ' + file);
    offset = end + 1 + Number(header[1]) + 1;
    return [file, blobs.toString('utf8', end + 1, offset - 1)];
  }));
}
