// agy が上限の 1 行を流したあと session/prompt の応答を返さない回（Issue #339）の、内部呼び出しと /compact。
// 会話のターン本体は tests/unit/server-antigravity.mjs。バックエンドを読み込むと置き場の掃除が走るので、置き場を分けた別プロセス（tests/lib/agy-refusal-worker.mjs）で回す
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { ROOT } from "../lib/server.mjs";

export const name = "antigravity-refusal-hang";
export const title = "antigravity: 上限の 1 行の後に応答が返らない回を、内部呼び出し・/compact も上限として終える";

export default async function (t) {
  const { stdout } = await promisify(execFile)(process.execPath, [path.join(ROOT, "tests/lib/agy-refusal-worker.mjs")], { timeout: 120_000 });
  let checks = [];
  try { checks = JSON.parse(stdout); } catch { t.ok("worker の結果が読める", false, stdout.slice(0, 500)); return; }
  t.ok("worker の判定が揃う", checks.length >= 6, `${checks.length} 件`);
  for (const c of checks) t.ok(c.label, c.pass, c.detail);
}
