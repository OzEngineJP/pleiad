// 未定義の名前の lint（scripts/lint-undefined-names.mjs）を npm test からも通す。
import { lintRepo, selftest } from '../../scripts/lint-undefined-names.mjs';

export const name = 'undefined-names-lint';
export const title = '未定義の名前の lint — web/ と core/ の .mjs に、宣言の無い名前を読む所が無い';

export default function (t) {
  const fails = selftest();
  t.ok('lint の自己診断が通る', !fails.length, fails.join(' / '));
  const { files, problems } = lintRepo();
  t.ok('web/ と core/ の走査対象が見つかる', files.length > 500, `${files.length} ファイル`);
  t.ok('宣言の無い名前を読む所が無い', !problems.length, problems.map((p) => p.message).slice(0, 5).join(' / '));
  t.note(`${files.length} ファイルを走査、${problems.length} 件`);
}
