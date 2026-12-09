// 待ちの文言の lint（tests/lint-wait-text.mjs）。「読み込み中…」「〜しています」のような待ちの文言が、
// 区分と理由の無いまま辞書・直書きに増えていないことを見る。lint 自身の自己診断も一緒に回す。
import { lintRepo, selftest } from "../lint-wait-text.mjs";

export const name = "wait-text-lint";
export const title = "待ちの文言が増えていない（辞書と直書きの lint）";

export default function (t) {
  const lines = [];
  t.ok("lint の自己診断が通る", selftest((l) => lines.push(l)) === 0, lines.filter((l) => l.startsWith("FAIL")).join(" / "));

  const { problems, hits, hardcoded } = lintRepo();
  const byRule = {};
  for (const p of problems) byRule[p.rule] = (byRule[p.rule] ?? 0) + 1;
  for (const p of problems.slice(0, 30)) t.note(`${p.file}${p.line ? ":" + p.line : ""}  [${p.rule}]  ${p.message}`);
  if (problems.length > 30) t.note(`…あと ${problems.length - 30} 件（node tests/lint-wait-text.mjs で全部）`);
  t.ok("待ちの文言の問題が 0 件", problems.length === 0,
       problems.length ? Object.entries(byRule).map(([r, n]) => `${r}: ${n}`).join(", ") : `検出は辞書 ${hits.length} 件・直書き ${hardcoded.length} 件（基準どおり）`);
}
