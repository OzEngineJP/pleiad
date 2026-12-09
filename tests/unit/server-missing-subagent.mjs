// 子（サブエージェント）の会話の transcript が消えていても、親の会話の記録に残る委譲ツールの結果から、子のカードを空にせず開ける。
//   - findSubagent: ネイティブに子が無くても、記録に委譲ツールの呼び出しがあれば record:<ツール id> と missingContent を返す（無ければ agentId: null）
//   - loadSubagent: record:<ツール id> は記録の結果の文だけを 1 発言で返し、missingContent を付ける。依頼文も記録の入力から返す
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { startServer } from "../lib/server.mjs";
import { open } from "../lib/ws-client.mjs";

export const name = "server-missing-subagent";
export const title = "子の会話の内容が消えていても、記録に残る結果の文でカードを開ける（missingContent）";

const ID = "missing-subagent-1209";
const start = Date.parse("2026-12-09T09:00:00+09:00");

async function seed(dir, cwd) {
  await fs.mkdir(path.join(dir, "conversations"), { recursive: true });
  const at = k => new Date(start + k * 60_000).toISOString();
  const messages = [
    { role: "user", text: "調べて", uuid: `claude:${ID}:u1`, at: at(0), backend: "claude" },
    { role: "assistant", text: "任せました", uuid: `claude:${ID}:a1`, at: at(1), backend: "claude", toolCalls: [
      { id: "task-gone", name: "Task", input: { description: "調査", prompt: "依頼の文" }, result: { text: "調べ終わりました", isError: false, truncated: false } },
      { id: "task-failed", name: "Task", input: { description: "失敗", prompt: "別の依頼" }, result: { text: "壊れました", isError: true, truncated: false } }] },
  ];
  const info = { sessionId: ID, title: "Missing subagent", cwd, createdAt: start, lastModified: Date.parse(messages.at(-1).at) };
  await fs.writeFile(path.join(dir, "conversations", `${ID}.json`), JSON.stringify({ messages }));
  await fs.writeFile(path.join(dir, "conversations.json"), JSON.stringify({
    [ID]: { segments: [{ backend: "claude", nativeId: `n-${ID}` }], info, backend: "fake", nativeId: null, base: messages.length },
  }));
  await fs.writeFile(path.join(dir, "sessions.json"), JSON.stringify({
    [ID]: { backend: "fake", title: info.title, cwd, createdAt: info.createdAt, lastModified: info.lastModified },
  }));
}

export default async function (t) {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), "agent-host-missing-subagent-"));
  const cwd = path.join(scratch, "work");
  await fs.mkdir(cwd, { recursive: true });
  await seed(scratch, cwd);
  const server = await startServer({ env: { PLEIAD_BACKENDS: "fake" }, dataDir: scratch });
  let client;
  try {
    client = await open(server);
    const found = await client.cmd("findSubagent", { sessionId: ID, toolId: "task-gone" });
    t.ok("ネイティブに子が無くても、記録の委譲ツールから record:<id> で開ける（内容が無い印付き）",
      found.agentId === "record:task-gone" && found.missingContent === true && found.status === "completed", JSON.stringify(found));
    const failed = await client.cmd("findSubagent", { sessionId: ID, toolId: "task-failed" });
    t.ok("失敗した結果は failed で返す", failed.agentId === "record:task-failed" && failed.status === "failed", JSON.stringify(failed));
    t.ok("記録にも無いツールの id は null", (await client.cmd("findSubagent", { sessionId: ID, toolId: "no-such-call" })).agentId === null);

    const read = await client.cmd("loadSubagent", { sessionId: ID, agentId: "record:task-gone" });
    t.ok("子の中身の代わりに、記録の結果の文を 1 発言で返す（missingContent）",
      read.missingContent === true && read.messages.length === 1 && read.messages[0].role === "assistant" && read.messages[0].text === "調べ終わりました", JSON.stringify(read));
    t.ok("依頼の文は記録の入力から返す", read.prompt === "依頼の文", String(read.prompt));
    const unknown = await client.cmd("loadSubagent", { sessionId: ID, agentId: "record:no-such-call" });
    t.ok("記録に無い呼び出しは空の発言（画面は内容が無い印だけを出す）", unknown.missingContent === true && unknown.messages.length === 0, JSON.stringify(unknown));
  } finally {
    client?.close(); await server.stop();
    await fs.rm(scratch, { recursive: true, force: true });
  }
}
