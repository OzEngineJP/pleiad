// サーバを立てて実際に LLM を呼ぶテスト。CI では回さない。手元で明示的に叩く用。
//
//   npm run test:e2e                 全部
//   npm run test:e2e -- mode model   名前で絞る（部分一致）
//
// サーバの起動・停止はこちらで面倒を見る。ポートは OS に空きを選ばせるので、
// 7420 が塞がっていても普段のサーバが動いたままでも衝突しない。
// sidecar と作業用ファイルは使い捨ての一時ディレクトリへ逃がす。
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runCase, summarize, pick } from "./lib/harness.mjs";
import { startServer, ROOT } from "./lib/server.mjs";
import { open } from "./lib/ws-client.mjs";
import { scrubInheritedEnv } from "./lib/inherited-env.mjs";

// インストール版 Pleiad の会話のシェルから継いだ Pleiad の変数は外す（tests/lib/inherited-env.mjs。PLEIAD_SERVER_LOG などが起動するサーバーへ渡ると、起動の合図が見えない）。
// 実際の LLM を使うので利用者の上書き（PLEIAD_CODEX_BIN など）は残る
scrubInheritedEnv();

// 言語は日本語に固定する（tests/run.mjs と同じ理由）。起動するサーバーへも引き継がれる
process.env.PLEIAD_LOCALE ||= "ja";

const dir = new URL("./e2e/", import.meta.url);
const files = (await fs.readdir(dir)).filter((f) => f.endsWith(".mjs")).sort();
const cases = [];
for (const file of files) cases.push(await import(new URL(encodeURIComponent(file), dir)));
// 切断の試験だけは猶予を短くした専用サーバーを使うので最後にする。
cases.sort((a, b) => Number(a.name === "disconnect") - Number(b.name === "disconnect"));

const selected = pick(cases, process.argv.slice(2));
if (!selected.length) process.exit(1);

console.log("これは実際に LLM を呼ぶ。時間と使用量がかかる。");
const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "agent-host-e2e-")));
const dataDir = path.join(scratch, "data");
console.log(`作業場所  ${scratch}`);

const suites = [];
let server = null;
let sig = null;
const t0 = Date.now();

try {
  for (const mod of selected) {
    // 同じ設定のサーバは使い回し、要るときだけ立て直す
    const serverEnv = mod.serverEnv ?? {};
    const next = JSON.stringify(serverEnv);
    if (next !== sig) {
      if (server) await server.stop();
      server = await startServer({ env: serverEnv, dataDir });
      sig = next;
      console.log(`\nサーバ起動  port=${server.port}${Object.keys(serverEnv).length ? `  ${next}` : ""}`);
    }

    const work = path.join(scratch, "work", mod.name);
    await fs.mkdir(work, { recursive: true });

    const ctx = {
      server, root: ROOT, work, serverEnv,
      /** このサーバへ1本つなぐ。port と token は埋めてある。 */
      open: (opts = {}) => open({ port: server.port, token: server.token, ...opts }),
    };

    const suite = await runCase(mod, ctx);
    if (suite.failed) suite.serverLog = server.tail(12);
    suites.push(suite);
  }
} finally {
  if (server) await server.stop();
}

const code = summarize(suites);
for (const s of suites.filter((x) => x.serverLog)) {
  console.log(`\n  [${s.name}] のときのサーバ出力（末尾）:\n${s.serverLog.replace(/^/gm, "    ")}`);
}
console.log(`\n  ${((Date.now() - t0) / 1000 / 60).toFixed(1)} 分`);

// 落ちたときだけ現場を残す。通ったなら片付ける
if (code === 0) await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
else console.log(`  作業場所を残した: ${scratch}`);

process.exit(code);
