// tests/unit/runner-contract.mjs の試験用の入口。tests/run.mjs と同じ作りで、登録だけを tests/lib/runner-fixtures/ の小さな suite にする。
//   RUNNER_FIXTURE_FILES  登録する suite（"./fx-pass-a.mjs" の JSON 配列）
//   RUNNER_FIXTURE_WEIGHTS  時間の重み（既定 tests/lib/runner-fixtures/weights.json）
//   RUNNER_FIXTURE_LOCK   1 のときだけ、重い処理の鍵を tests/run.mjs と同じに扱う（tests/unit/heavy-lock.mjs が、鍵の置き場を一時にして試す）。
//                         無いときは鍵を取らない。この入口は全部の試験（鍵を持つ親）の中の runner-contract からも走るので、取ると、枠を持つ親の中でもう 1 つ枠を待って止まる
process.env.AGENT_HOST_LOCALE ||= "ja";
import * as testEnv from "./test-env.mjs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { main } from "./runner.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const dir = path.join(here, "runner-fixtures");
const code = await main({
  suites: JSON.parse(process.env.RUNNER_FIXTURE_FILES ?? "[]"),
  baseDir: dir,
  unitDir: null,
  argv: process.argv.slice(2),
  root: path.resolve(here, "..", ".."),
  weightsFile: process.env.RUNNER_FIXTURE_WEIGHTS ?? path.join(dir, "weights.json"),
  testEnv: process.env.RUNNER_FIXTURE_LOCK === "1" ? testEnv : { ...testEnv, inheritedLockEnv: { held: "1" } },
});
await testEnv.cleanupTestData();
process.exit(code);
