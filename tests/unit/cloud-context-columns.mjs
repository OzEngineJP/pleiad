// クラウドのホスト（PLEIAD_KIND=cloud）で、指示・Skills・外部 MCP・Pleiad の指示の列と保存が Pleiad Agent に効くこと。
// 本体の判定はプロセス起動時の環境で決まるので、子プロセスで確かめる（tests/lib/cloud-context-columns-child.mjs）。
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const name = 'cloud-context-columns';
export const title = 'クラウドのホスト: 指示・Skills・外部 MCP・Pleiad の指示の列と入切が Pleiad Agent に効く';

export default async function (t) {
  const child = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../lib/cloud-context-columns-child.mjs');
  const rows = JSON.parse(execFileSync(process.execPath, [child], {
    encoding: 'utf8',
    env: { ...process.env, PLEIAD_KIND: 'cloud', PLEIAD_LOCALE: 'ja' },
    windowsHide: true,
  }));
  t.ok('クラウドの列の検査が揃っている', rows.length >= 14, String(rows.length));
  for (const row of rows) t.ok(row.name, row.ok, typeof row.detail === 'string' ? row.detail : JSON.stringify(row.detail));
}
