// 宛先の別名（'local'）の lint（scripts/lint-host-ref.mjs）を npm test からも通す。
import { lintRepo, selftest } from '../../scripts/lint-host-ref.mjs';

export const name = 'host-ref-lint';
export const title = '宛先の lint — web/ に手元の別名 \'local\'・宛先の推測が残っていない';

export default function (t) {
  const fails = selftest();
  t.ok(fails.length === 0, `lint の自己診断が通る ${fails.join(' / ')}`);
  const { files, problems } = lintRepo();
  t.ok(files.length > 50, `web/ の走査対象が見つかる（${files.length} ファイル）`);
  t.ok(problems.length === 0, `web/ に手元の別名・宛先の推測が無い ${problems.map((p) => p.message).slice(0, 5).join(' / ')}`);
  t.note(`${files.length} ファイルを走査、${problems.length} 件`);
}
