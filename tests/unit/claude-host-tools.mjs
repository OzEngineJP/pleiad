// Claude の host の道具（set_status・set_title・fork）の失敗と、思考の要約の指定。
// 会話の ID がまだ無いときは isError で返し、次の操作を伝える。thinking は display: 'summarized' で要約を受け取る。
// SDK の query を身代わりに差し替え（setClaudeSdkForTest）、CLI も LLM も呼ばない。
import { backend as claude, buildToolServer, setClaudeSdkForTest } from "../../core/backends/claude.mjs";

export const name = "claude-host-tools";
export const title = "Claude: host の道具の失敗に isError を付ける・thinking の要約を受け取る";

export default async function (t) {
  // ---- host の道具: 会話の ID が無いときは isError
  const handlers = {};
  const api = { createSdkMcpServer: (o) => o, tool: (toolName, _d, _s, handler) => { handlers[toolName] = handler; return { name: toolName }; } };
  buildToolServer({ locale: "ja", sessionId: null, hostInvoke: async () => ({ sessionId: "child" }) }, api);
  for (const [toolName, args] of [["set_status", { status: "x" }], ["set_title", { title: "x" }], ["fork", {}]]) {
    const r = await handlers[toolName](args);
    t.ok(`${toolName}: 会話の ID が無いときは isError で、次の操作を伝える`, r.isError === true && /もう一度/.test(r.content?.[0]?.text ?? ""), JSON.stringify(r));
  }
  const ok = {};
  buildToolServer({ locale: "ja", sessionId: "s1", hostInvoke: async () => ({ sessionId: "child" }) }, { ...api, tool: (n, _d, _s, h) => { ok[n] = h; return { name: n }; } });
  t.ok("会話の ID があれば成功（isError なし）", (await ok.set_status({ status: "x" })).isError === undefined && (await ok.fork({})).isError === undefined);

  // ---- thinking の指定
  let captured = null;
  const query = ({ options }) => {
    captured = options;
    return { async *[Symbol.asyncIterator]() { yield { type: "result", subtype: "success", num_turns: 1 }; }, interrupt: async () => ({}), close() {} };
  };
  const restore = setClaudeSdkForTest({ query, executable: () => "claude-fake" });
  try {
    await claude.runTurn({
      prompt: "hi", sessionId: null, cwd: process.cwd(), mode: "default",
      emit: () => {}, askPermission: async () => ({ allow: true }), signal: new AbortController(), control: {}, hostSessionId: "host-test",
    }).catch(() => {});
    t.ok("thinking は adaptive で、要約（summarized）を受け取る", captured?.thinking?.type === "adaptive" && captured.thinking.display === "summarized", JSON.stringify(captured?.thinking));
  } finally { restore(); }
}
