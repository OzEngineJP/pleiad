import { fileURLToPath } from 'node:url';
import { lintTree, selftest } from '../../scripts/lint-doc-refs.mjs';

export const name = 'doc-refs-lint';
export const title = '文書への参照はファイル名だけで、指す先が実在する';

const root = fileURLToPath(new URL('../../', import.meta.url));

export default async (t) => {
  const fails = selftest();
  t.ok('検査が違反の見本を拾い、正しい書き方を拾わない', fails.length === 0, fails.join(' / '));
  const problems = lintTree(root);
  t.ok('ツリーに節の参照・実在しないパス・見本の置き忘れが無い', problems.length === 0,
    problems.slice(0, 10).map(p => `${p.at}: ${p.kind}: ${p.text}`).join(' / '));
};
