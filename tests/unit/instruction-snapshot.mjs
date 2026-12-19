import { collect, render, measure, diffSnapshots, readLimits, ALL_KINDS, SNAPSHOT_LOCALES, UPDATE_COMMAND } from '../lib/instruction-snapshot.mjs';

export const name = 'instruction-snapshot';
export const title = '指示文の写し: 種類×エージェントごとの写しとの一致・種類ごとの大きさの上限';

const WRITE_LIMITS = 'node tests/instruction-snapshot.mjs --write-limits';

export default async function (t) {
  const data = await collect();
  const files = render(data);
  for (const [file, text] of files) {
    t.ok(`${file} にトークンの見積もりを残さない`, !/約\s*\d+\s*トークン/.test(text));
  }

  // 1. 写し（tests/instruction-snapshots/）と一致する。文や道具の定義を変えたら、写しを作り直して差分を PR に出す
  const d = await diffSnapshots(files);
  const problems = [...d.changed.map((f) => `変わった: ${f}`), ...d.missing.map((f) => `無い: ${f}`), ...d.stale.map((f) => `余り: ${f}`)];
  t.ok(`モデルに届く指示・道具の定義が写しと同じ（違うなら ${UPDATE_COMMAND} で作り直し、差分を PR に出す）`, problems.length === 0, problems.join(' / '));

  // 2. 種類ごとの大きさの上限。上げるときは tests/instruction-limits.json を同じ PR で直す（差分に出る）
  const limits = await readLimits();
  const now = measure(data);
  for (const kind of ALL_KINDS) {
    for (const locale of SNAPSHOT_LOCALES) {
      const limit = limits.instruction?.[kind]?.[locale];
      t.ok(`${kind}（${locale}）の上限が tests/instruction-limits.json にある`, Number.isFinite(limit));
      t.ok(`${kind}（${locale}）の指示が上限以内（${now.instruction[kind][locale]} / ${limit} トークン。上げるなら tests/instruction-limits.json を同じ PR で直す。今の大きさに合わせるなら ${WRITE_LIMITS}）`,
        now.instruction[kind][locale] <= limit);
    }
  }
}
