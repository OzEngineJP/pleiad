// 指示と道具の写し（tests/instruction-snapshots/）の作り直し。
//   node tests/instruction-snapshot.mjs --update        写しを書き直す（文・道具の定義を変えたら流す。差分が PR に出る）
//   node tests/instruction-snapshot.mjs --write-limits  上限の表（tests/instruction-limits.json）を今の大きさに合わせて書く（上げる・下げるが PR に出る）
//   node tests/instruction-snapshot.mjs                 置いてある写しと比べる（試験と同じ検査）
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { collect, render, measure, diffSnapshots, writeSnapshots, LIMITS_FILE, UPDATE_COMMAND } from './lib/instruction-snapshot.mjs';

const arg = process.argv[2];
const data = await collect();
const files = render(data);
if (arg === '--update') {
  await writeSnapshots(files);
  console.log(`wrote ${files.size} files to tests/instruction-snapshots/`);
} else if (arg === '--write-limits') {
  // 余裕は 5%（100 トークン単位で切り上げ）。試験は「上限を超えたら落ちる」だけで、下げるのは人が決めて PR に出す
  const round = (n) => Math.ceil((n * 1.05) / 100) * 100;
  const now = measure(data);
  const limits = { instruction: {}, tools: {} };
  for (const [kind, byLocale] of Object.entries(now.instruction)) limits.instruction[kind] = Object.fromEntries(Object.entries(byLocale).map(([l, n]) => [l, round(n)]));
  limits.tools = Object.fromEntries(Object.entries(now.tools).map(([l, n]) => [l, round(n)]));
  // 道具 1 つの定義の上限（バイト）と、サーバーごとの道具の数の上限（数は余裕なし）
  limits.toolBytes = Object.fromEntries(Object.entries(now.toolBytes).map(([l, n]) => [l, round(n)]));
  limits.toolCount = now.toolCount;
  await fs.writeFile(fileURLToPath(LIMITS_FILE), `${JSON.stringify(limits, null, 2)}\n`);
  console.log('wrote tests/instruction-limits.json');
} else {
  const d = await diffSnapshots(files);
  const problems = [...d.changed.map((f) => `変わった: ${f}`), ...d.missing.map((f) => `無い: ${f}`), ...d.stale.map((f) => `余り: ${f}`)];
  if (problems.length) { console.error(`${problems.join('\n')}\n作り直す: ${UPDATE_COMMAND}`); process.exit(1); }
  console.log('instruction snapshots are up to date');
}
