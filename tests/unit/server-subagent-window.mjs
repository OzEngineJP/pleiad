// サブエージェントの会話の読み出し（loadSubagent）の窓を、サーバー越しに確かめる。発言 200 件の長い子で、
//   - 窓の頼み（window.tail・tailBytes）は末尾の窓だけを運ぶ（base・total が付き、全部の読み出しの末尾と同じ並び）
//   - 持っている窓の続き（syncRequest）は、増えた発言だけを返す。つなぐと全部の読み出しと同じ
//   - 窓の中の発言に後からツールの結果が付いたら、続きにせず窓を返す（結果が画面に届く）。keep があれば、その位置より手前から返す
//   - 上へ巻いたときの遡り（older）は手前だけを返し、つなぐと全部の読み出しと同じ
//   - 窓の頼みが無い読み出し（AI の会話から・古い画面）は今までどおり全部
// 画面の側（作業の詳細のサブエージェントの筋）は tests/browser/subagent-window.mjs
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { startServer } from "../lib/server.mjs";
import { open } from "../lib/ws-client.mjs";
import { syncRequest, joinReply, joinOlder, anchorSig, WINDOW_MESSAGES, WINDOW_BYTES } from "../../web/history-sync.mjs";

export const name = "server-subagent-window";
export const title = "loadSubagent の窓: 末尾だけを運び、続きは増えた分だけ、途中の結果の変化は窓で、遡りでつなぐと全量と同じ";

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const size = x => JSON.stringify(x).length;
const start = Date.parse("2026-11-20T09:00:00+09:00");

/** 長い子の記録。ツールを呼ぶ発言と本文の発言が交互に並ぶ（ネイティブのサブエージェントの形） */
function nativeMessages(n, from = 0) {
  return Array.from({ length: n }, (_, k) => {
    const i = from + k, at = new Date(start + i * 1000).toISOString();
    return i % 2 === 0
      ? { role: "assistant", text: "", at, toolCalls: [{ id: `t${i}`, name: "Bash", input: { command: `grep -n 項目${i} src/file${i}.mjs` }, result: { text: `行 ${i}\n`.repeat(30), isError: false } }] }
      : { role: "assistant", text: `記録 ${i} を読みました。${"調べた内容の説明です。".repeat(8)}`, at };
  });
}

export default async function (t) {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), "ply-subagent-window-"));
  const cwd = path.join(scratch, "work");
  await fs.mkdir(cwd, { recursive: true });
  const seedFile = path.join(scratch, "fake-subagents.json");
  await fs.writeFile(seedFile, "{}");
  const server = await startServer({ dataDir: path.join(scratch, "data"), env: { AGENT_HOST_BACKENDS: "fake", AGENT_HOST_FAKE_SUBAGENTS: seedFile } });
  let client;
  try {
    client = await open(server);
    await client.cmd("authLogin", { backend: "fake" });
    await client.cmd("completeSetup", { backend: "fake" });
    const { sessionId } = await client.runTurn({ backend: "fake", cwd, prompt: "echo:サブエージェントの親" });
    const AGENT = "agent-long";
    let raw = nativeMessages(200);
    const seed = () => fs.writeFile(seedFile, JSON.stringify({ [sessionId]: [{ id: AGENT, toolUseId: "call-1", status: "running", startedAt: new Date(start).toISOString(), endedAt: null, messages: raw }] }));
    await seed();
    const read = (window) => client.cmd("loadSubagent", window ? { sessionId, agentId: AGENT, window } : { sessionId, agentId: AGENT });
    const tailOnly = { tail: WINDOW_MESSAGES, tailBytes: WINDOW_BYTES };

    // ---------------------------------------------------------------- 全部と窓
    const full = await read(null);
    t.ok("（前提）窓の頼みが無い読み出しは全部で、窓の印（base）が無い", full.messages.length === 200 && !("base" in full), `n=${full.messages.length} base=${full.base}`);
    const win = await read(tailOnly);
    t.ok("窓の頼みは末尾の窓だけを運ぶ（base・total が付く）", win.base > 0 && win.total === 200 && win.messages.length + win.base === 200 && win.messages.length <= WINDOW_MESSAGES + 20,
      `base=${win.base} n=${win.messages.length} total=${win.total}`);
    t.ok("窓の並びは全部の読み出しの末尾と同じ（最新の発言が入る）", same(win.messages, full.messages.slice(win.base)));
    t.ok("窓の返事は全部よりずっと小さい", size(win) * 2 < size(full), `${size(win)} / ${size(full)}`);

    // ---------------------------------------------------------------- 続き（増えた分だけ）
    raw = [...raw, ...nativeMessages(3, 200)];
    await seed();
    let held = { messages: win.messages, presents: [], base: win.base, presentBase: 0 };
    let ask = syncRequest(held.messages, [], { base: held.base });
    const more = await read({ ...tailOnly, ...ask, keep: held.base });
    const joined = joinReply(held, more, ask);
    const full2 = await read(null);
    t.ok("持っている窓の続きは、増えた発言だけを返す", Number.isInteger(more.from) && more.messages.length === 3 + 2 && more.total === 203, `from=${more.from} n=${more.messages.length}`);
    t.ok("続きをつなぐと、全部の読み出しの同じ位置からと同じ", joined && same(joined.messages, full2.messages.slice(held.base)) && joined.base === held.base);
    held = joined;

    // ---------------------------------------------------------------- 遡り
    const older = { before: held.base, presentBefore: 0, count: WINDOW_MESSAGES, bytes: WINDOW_BYTES, check: anchorSig(held.messages[0]) };
    const back = await read({ older });
    const up = joinOlder(held, back, older);
    t.ok("遡りは窓の手前だけを返す", back.older === true && back.until === held.base && back.base < held.base && back.messages.length === held.base - back.base, `base=${back.base} until=${back.until}`);
    t.ok("遡りをつなぐと、全部の読み出しの同じ位置からと同じ", up && same(up.messages, full2.messages.slice(up.base)));
    const stale = await read({ older: { ...older, check: "合わない印" } });
    t.ok("手前が書き換わっていたら stale（画面は読み直す）", stale.stale === true && stale.messages.length === 0);
    held = up;

    // ---------------------------------------------------------------- 途中の発言に後からツールの結果が付く
    const late = 196;   // 末尾の 2 件（続きの重なり）より手前で、窓の中
    raw = raw.map((m, i) => i === late ? { ...m, toolCalls: m.toolCalls.map(c => ({ ...c, result: { text: "後から届いた結果", isError: false } })) } : m);
    await seed();
    ask = syncRequest(held.messages, [], { base: held.base });
    const changed = await read({ ...tailOnly, ...ask, keep: held.base });
    const result = changed.messages[late - changed.base]?.toolCalls?.[0]?.result?.text;
    t.ok("途中の発言に結果が付いたら、続きにせず窓を返す（後から来た結果が届く）", !Number.isInteger(changed.from) && result === "後から届いた結果", `from=${changed.from} result=${String(result).slice(0, 20)}`);
    t.ok("keep（画面が持っている先頭）があれば、ちょうどその位置から返す（上へ巻いて足した分を消さず、持っていない手前は足さない）",
      changed.base === held.base && changed.messages.length + changed.base === 203, `base=${changed.base} keep=${held.base}`);
    const noKeep = await read({ ...tailOnly, ...ask });
    t.ok("keep が無ければ末尾の窓", noKeep.base > held.base && noKeep.messages.length + noKeep.base === 203, `base=${noKeep.base}`);
  } finally {
    client?.close();
    await server.stop();
    await fs.rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
