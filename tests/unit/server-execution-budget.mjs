// 実行の予算（core/execution-budget.mjs）を、サーバー全体を通して確かめる。LLM もネットワークも要らない（PLEIAD_BACKENDS=fake）。
//
// 他の試験は PLEIAD_TEST_NO_BUDGET_NOTE=1（tests/lib/test-env.mjs）で毎ターンの先頭の行を足さずに走る。この試験だけ外して、
//  - 通常の会話の各ターンの先頭に、予算の 1 行が利用者側の文脈（turn-context の system 行）として 1 回ずつ入ること
//  - その行は台帳の「見せる」上限（圧縮の位置）を含まない通常の会話では、期限なし・資源を使ってよい、で始まること
//  - 予算の行が会話の発言（user の行）を変えないこと
// を確かめる。台帳の見せる上限が行に載ることは tests/unit/execution-budget.mjs が確かめる。
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { startServer, ROOT } from "../lib/server.mjs";
import { open } from "../lib/ws-client.mjs";

export const name = "server-execution-budget";
export const title = "実行の予算: 通常の会話の各ターンの先頭に、予算の 1 行が 1 回ずつ入る";

export default async function (t) {
  const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "agent-host-budget-")));
  const server = await startServer({
    env: { PLEIAD_BACKENDS: "fake", PLEIAD_TEST_NO_BUDGET_NOTE: "" },
    dataDir: path.join(scratch, "data"),
    timeoutMs: 30_000,
  });
  const c = await open({ port: server.port, token: server.token });
  try {
    const first = await c.runTurn({ prompt: "echo:こんにちは", sessionId: null, cwd: ROOT, backend: "fake", mode: "default" }, { ms: 20_000 });
    const second = await c.runTurn({ prompt: "echo:つづき", sessionId: first.sessionId, cwd: ROOT }, { ms: 20_000 });
    t.ok("2 ターンとも ok で終わる", first.outcome === "ok" && second.outcome === "ok", `${first.outcome} / ${second.outcome}`);

    const loaded = await c.cmd("loadSession", { sessionId: first.sessionId });
    const notes = loaded.messages.filter((m) => m.role === "system" && /^実行の予算: /.test(m.body ?? m.text ?? ""));
    t.ok("予算の行は各ターンの先頭に 1 回ずつ（2 ターンで 2 行）", notes.length === 2, `${notes.length} 行`);
    const body = notes[0]?.body ?? notes[0]?.text ?? "";
    t.ok("通常の会話は期限なし・資源を使ってよい", body.includes("期限なし") && body.includes("資源を使ってよい"), body);
    t.ok("開始の時刻が入る", /開始 \d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(body), body);
    const users = loaded.messages.filter((m) => m.role === "user").map((m) => m.text);
    t.ok("発言（user の行）は予算の行に変えられない", users.join("|") === "echo:こんにちは|echo:つづき", users.join("|"));
  } finally {
    c.close?.();
    await server.stop();
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}
