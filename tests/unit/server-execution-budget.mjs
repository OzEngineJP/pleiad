// 実行の予算（core/execution-budget.mjs）を、サーバー全体を通して確かめる。LLM もネットワークも要らない（PLEIAD_BACKENDS=fake）。
//
// 他の試験は PLEIAD_TEST_NO_BUDGET_NOTE=1（tests/lib/test-env.mjs）で毎ターンの先頭の行を足さずに走る。この試験だけ外して、
//  - 通常の会話の各ターンの先頭に、予算の 1 行が利用者側の文脈（turn-context の system 行）として 1 回ずつ入ること
//  - その行は台帳の「見せる」上限（圧縮の位置）を含まない通常の会話では、期限なし・資源を使ってよい、で始まること
//  - 予算の行が会話の発言（user の行）を変えないこと
//  - bot の行の圧縮の位置は、まだ窓を測っていない最初のターンでも、モデルの一覧の長さで丸めた数になること
//  - 窓を測った後のターンでは、一覧の長さではなく測った窓の長さで丸めた数になること
// を確かめる。台帳の見せる上限が行に載ることは tests/unit/execution-budget.mjs が確かめる。
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { startServer, ROOT } from "../lib/server.mjs";
import { open, sleep } from "../lib/ws-client.mjs";

export const name = "server-execution-budget";
export const title = "実行の予算: 通常の会話の各ターンの先頭に、予算の 1 行が 1 回ずつ入る";

export default async function (t) {
  const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "agent-host-budget-")));
  const modelsFile = path.join(scratch, "models.json");
  await fs.writeFile(modelsFile, JSON.stringify({ models: {
    smart: { label: "Smart", efforts: [], contextTokens: 1_000_000 },
    tiny: { label: "Tiny", efforts: [], contextTokens: 270_000 },
  } }));
  const server = await startServer({
    env: { PLEIAD_BACKENDS: "fake", PLEIAD_TEST_NO_BUDGET_NOTE: "", PLEIAD_FAKE_MODELS: modelsFile },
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

    // bot の最初のターン（窓はまだ測っていない）。返事の notes に入った予算の行を読む
    const call = (op, args) => c.cmd("invoke", { op, args });
    await call("settings.set", { key: "botEnabled", value: true });
    // DM の投稿は 1 つが 1 本のスレッドで、同じスレッドへの返信が同じ会話の次のターンになる
    let thread;
    const botLine = async (channelId, threadId) => {
      const post = await call("channels.post", { channelId, ...(threadId ? { threadId } : {}), text: "notes:" });
      thread = threadId ?? post.id;
      const end = Date.now() + 20_000;
      while (Date.now() < end) {
        const { posts } = await call("channels.read", { channelId, threadId: thread });
        // 前のターンの返事も残るので、今の発言より後の返事を読む
        const reply = posts.slice(posts.findIndex((p) => p.id === post.id) + 1).find((p) => p.author?.kind === "bot" && p.state === "done");
        if (reply) return /圧縮は約[^）]*）/.exec(reply.text ?? "")?.[0] ?? reply.text;
        await sleep(50);
      }
      return "timed out";
    };
    const newBot = async (name, model) => {
      const bot = await call("bots.create", { name, icon: "🦉", backend: "fake", ...(model ? { model } : {}) });
      await call("bots.update", { botId: bot.id, pulse: { on: false } });
      return bot;
    };
    const owl = await newBot("Owl");
    const long = await botLine(owl.dmChannelId);
    t.ok("bot の最初のターン: 1M のモデルは 500k（長さ不明の 400k にしない）", long.startsWith("圧縮は約 500k") && long.includes("450k"), long);
    // 偽バックエンドは窓を 200k と測る（一覧の 1M と違う）
    const measured = await botLine(owl.dmChannelId, thread);
    t.ok("bot の 2 ターン目: 測った窓（200k）で丸める（一覧の 1M は読まない）", measured.startsWith("圧縮は約 200k") && measured.includes("150k"), measured);
    const lynx = await newBot("Lynx", "tiny");
    const short = await botLine(lynx.dmChannelId);
    t.ok("bot の最初のターン: 270k のモデルは 270k（組み立て直し 220k）", short.startsWith("圧縮は約 270k") && short.includes("220k"), short);
  } finally {
    c.close?.();
    await server.stop();
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}
