// 指示文の書き方の lint（tests/lint-instruction-text.mjs のラチェット）と、その規則（web/instruction-lint.mjs）の自己診断。
// モデルに届く指示と道具の説明に、強調語・考え方の指定・見直しの儀式・もう無い名前が基準より増えていないことを見る。減るのは許す。
import { lintRepo, selftest, UPDATE_COMMAND } from '../lint-instruction-text.mjs';
import { lintInstruction, noticeWords } from '../../web/instruction-lint.mjs';

export const name = 'instruction-text-lint';
export const title = '指示文の強調語・考え方の指定・見直しの儀式・旧名が基準より増えていない（規則は設定 › 指示 の知らせと共通）';

export default async function (t) {
  const fails = selftest();
  t.ok('lint の自己診断', fails.length === 0, fails.join(' / '));

  // 設定 › 指示 の知らせは同じ規則を使う。強調語・考え方の指定・旧名は知らせ、見直しの儀式は共通の文だけなので知らせない
  t.ok('利用者の指示: 強調語を知らせる', noticeWords('必ず守る。MUST follow.').join() === '必ず,MUST');
  t.ok('利用者の指示: 旧名を知らせる', noticeWords('ply_delegate を使う').join() === 'ply_delegate');
  t.ok('利用者の指示: 見直しの儀式は知らせない', noticeWords('double-check してから出す').length === 0);
  t.ok('利用者の指示: 普通の文は知らせない', noticeWords('Write short, plain sentences.').length === 0);
  t.ok('共通の文には見直しの儀式を当てる', lintInstruction('double-check', { shared: true }).kinds.ritual === 1);

  const result = await lintRepo();
  for (const problem of result.problems.slice(0, 20)) t.note(problem.message);
  t.ok('指示文の強調語・旧名などが基準より増えていない', result.problems.length === 0,
    result.problems.length ? `${result.problems.length} 件。node tests/lint-instruction-text.mjs で全部` : `${result.total} 件（基準以下）`);
  if (result.reduced.length) t.note(`基準より減った鍵 ${result.reduced.length} 件。${UPDATE_COMMAND} で基準を下げられる`);
}
