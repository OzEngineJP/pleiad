// mac-migtest の結果（mac-migtest-report/summary.json）を、GitHub Actions のジョブの要約（Markdown）に整える。
// 項目ごとの成否に加え、確かめ 1 つずつ（秘密が読めるか・関所が断るか）と片付けの警告も出す。
// 実行: node scripts/mac-migtest/summary.mjs [summary.json]（標準出力へ）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FIRST_LINE_CHARS = 300;

function firstLine(value) {
  return String(value ?? '').split('\n')[0].slice(0, FIRST_LINE_CHARS);
}

export function renderSummary(summary) {
  const lines = ['### Mac migration test', ''];
  for (const result of summary?.results ?? []) {
    lines.push(`- ${result.ok ? 'ok' : 'NOT OK'}: ${result.name}${result.ok ? '' : ` — ${firstLine(result.error)}`}`);
    for (const item of result.checks ?? []) lines.push(`  - ${item.ok ? 'ok' : 'NOT OK'}: ${item.name}${item.ok ? '' : ` — ${firstLine(item.error)}`}`);
    for (const warning of result.cleanupWarnings ?? []) lines.push(`  - cleanup warning: ${firstLine(warning)}`);
  }
  return `${lines.join('\n')}\n`;
}

export function renderMissing() {
  return 'No summary.json was produced; see the step logs.\n';
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const file = path.resolve(process.argv[2] ?? 'mac-migtest-report/summary.json');
  process.stdout.write(fs.existsSync(file) ? renderSummary(JSON.parse(fs.readFileSync(file, 'utf8'))) : renderMissing());
}
