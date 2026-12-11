// サイトの決まり（枠線・動き・文言・文の終わり）の lint を全部流す。1 つでも落ちたら終了コード 1。
//     node site/tools/lint-site.mjs
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const TOOLS = path.dirname(fileURLToPath(import.meta.url));
const STEPS = ["border", "motion", "words", "ending", "negative"];
const failed = [];
for (const name of STEPS) {
  console.log(`\n=== lint-${name} ===`);
  const r = spawnSync(process.execPath, [path.join(TOOLS, `lint-${name}.mjs`)], { stdio: "inherit" });
  if (r.status !== 0) failed.push(name);
}
console.log(failed.length ? `\n落ちた lint: ${failed.join(", ")}` : "\nすべて通った");
process.exit(failed.length ? 1 : 0);
