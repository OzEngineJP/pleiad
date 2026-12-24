// ロード済み thread/resume が以前の設定を返しても、次の turn には選択を適用する。
// 子プロセスも LLM も使わず、実バックエンドと状態を持つ RPC の境界を検証する。
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { backend, approvalTitle } from "../../core/backends/codex.mjs";
import { rpc } from "../../core/backends/codex-rpc.mjs";

export const name = "codex-mode";
export const title = "既存 Codex 会話の承認モードをターンごとに更新する";

export default async function (t) {
  let rollout;
  const originalFetch = globalThis.fetch;
  const originals = { request: rpc.request, attach: rpc.attach, claimOrphan: rpc.claimOrphan };
  const threads = new Map();
  let handlers;
  let sequence = 0;
  let lastTurn;
  let lastThread;
  const threadCalls = [];
  let asked = 0;
  let lastAsk = null;
  let modelReads = 0;
  const sandbox = { type: "workspaceWrite", writableRoots: [process.cwd()], networkAccess: false, excludeSlashTmp: true };

  rpc.attach = (_id, h) => { handlers = h; return () => {}; };
  rpc.claimOrphan = (h) => { handlers = h; return () => {}; };
  rpc.request = async (method, params) => {
    if (method.startsWith("thread/")) threadCalls.push({ method, params });
    if (method === "config/read") return { config: { model_reasoning_effort: "medium", model: "gpt-config" } };
    if (method === "model/list") { modelReads++; return { data: [] }; }
    if (method === "thread/start") {
      lastThread = params;
      const thread = { id: `thread-${++sequence}` };
      const initialSandbox = params.sandbox === "danger-full-access" ? { type: "dangerFullAccess" }
        : params.sandbox === "read-only" ? { type: "readOnly", networkAccess: false } : sandbox;
      const state = { thread, approvalPolicy: params.approvalPolicy, sandbox: initialSandbox };
      threads.set(thread.id, state);
      return state;
    }
    const state = threads.get(params.threadId);
    // 既存会話の設定を保持する。resume の引数を反射するだけの fake では回帰を見逃す。
    if (method === "thread/read" && rollout) return { thread: { modelProvider: lastThread.modelProvider, path: rollout } };
    if (method === "thread/resume") { lastThread = params; return state; }
    if (method === "thread/unsubscribe") return { status: "unsubscribed" };
    if (method !== "turn/start") throw new Error(`unexpected RPC: ${method}`);
    if (params.approvalPolicy != null) state.approvalPolicy = params.approvalPolicy;
    if (params.sandboxPolicy != null) state.sandbox = params.sandboxPolicy;
    lastTurn = params;
    const turnId = `turn-${++sequence}`;
    const h = handlers;
    const escalated = params.input[0].text === "escalate";
    queueMicrotask(async () => {
      try {
        if (state.approvalPolicy === "untrusted" || (state.approvalPolicy === "on-request" && escalated)) {
          await h.onRequest("item/commandExecution/requestApproval", {
            threadId: params.threadId, itemId: "command", command: "echo test",
          });
        }
        h.onNotification("turn/completed", { turn: { id: turnId, status: "completed" } });
      } catch (err) {
        h.onGone(err);
      }
    });
    return { turn: { id: turnId } };
  };

  const run = async (mode, sessionId, prompt = "normal", effort, model, autoCompactThreshold) => {
    const before = asked;
    const events = [];
    const result = await backend.runTurn({
      mode, sessionId, effort, model, autoCompactThreshold, cwd: process.cwd(), prompt,
      emit: (e) => events.push(e),
      askPermission: async (request) => { asked++; lastAsk = request; return { allow: true }; },
    });
    t.ok(`${mode}: ターンが完了`, events.some((e) => e.type === "turnResult" && e.outcome === "ok"));
    return { id: result.sessionId, approvals: asked - before, policy: threads.get(result.sessionId).approvalPolicy,
      sandbox: threads.get(result.sessionId).sandbox };
  };

  try {
    t.ok("UI 用の選択肢に Bypass とアクセス範囲の説明がある",
      backend.modes().yolo?.label === "Bypass" && backend.modes().yolo.note.includes("全ファイル"));
    const initial = await run("ask");
    t.ok("ask: 確認あり", initial.approvals === 1 && initial.policy === "untrusted");
    // E1-6: Codex の承認要求は title を運ばない（commandExecution は null）。承認カード・スレッドの承認の見出しが空にならないよう、コマンドの先頭で補う
    t.ok("Codex の承認カードの見出し（title）は、要求が運ばなくてもコマンドの先頭で補う", lastAsk?.toolName === "commandExecution" && lastAsk.title === "echo test", JSON.stringify(lastAsk));
    t.ok("approvalTitle: コマンドの 1 行目・長いものは切る・ファイルの変更は名前・理由・何も無ければ null",
      approvalTitle("commandExecution", { command: "\n  npm test\nnode x" }) === "npm test"
      && approvalTitle("commandExecution", { command: "a".repeat(200) }) === `${"a".repeat(80)}…`
      && approvalTitle("fileChange", { files: ["a.txt", "b.txt"] }) === "a.txt, b.txt"
      && approvalTitle("permissions", { reason: "ネットワークが要る" }) === "ネットワークが要る"
      && approvalTitle("commandExecution", { command: "", reason: "理由" }) === "理由"
      && approvalTitle("permissions", {}) === null && approvalTitle("commandExecution", undefined) === null);
    await run("ask", initial.id, "normal", "high");
    t.ok("再開ターンに effort を渡す", lastTurn.effort === "high");
    await run("ask", initial.id, "normal", "");
    t.ok("既定に戻すと前の effort を上書きする", lastTurn.effort === "medium");
    // ロード済みのスレッドは thread/resume の model を無視するので、作業の途中で選び直したモデルも turn/start で渡す
    await run("ask", initial.id, "normal", "high", "gpt-picked");
    t.ok("再開ターンに選んだモデルを渡す", lastTurn.model === "gpt-picked", JSON.stringify(lastTurn.model));
    await run("ask", initial.id, "normal", "high", "");
    t.ok("既定に戻すと前のモデルを公式の既定（config の model）で上書きする", lastTurn.model === "gpt-config", JSON.stringify(lastTurn.model));
    const auto = await run("auto", initial.id);
    t.ok("ask → auto: 通常操作は確認なし", auto.approvals === 0 && auto.policy === "on-request");
    const escalated = await run("auto", initial.id, "escalate");
    t.ok("auto: 明示された承認要求は人間に届ける", escalated.approvals === 1);
    const full = await run("full", initial.id, "escalate");
    t.ok("auto → full: never に更新される", full.approvals === 0 && full.policy === "never");
    t.ok("同じ sandbox の追加ルート・一時ディレクトリ設定を保持する",
      JSON.stringify(full.sandbox) === JSON.stringify(sandbox));
    const back = await run("ask", initial.id);
    t.ok("full → ask: 確認ありに戻る", back.approvals === 1 && back.policy === "untrusted");
    const fresh = await run("full");
    t.ok("新規 full も確認なし", fresh.approvals === 0 && fresh.policy === "never");
    const invalid = await run("unknown", initial.id);
    t.ok("不明な mode は確認ありに戻る", invalid.approvals === 1 && invalid.policy === "untrusted");

    const yolo = await run("yolo", initial.id);
    t.ok("既存会話の Bypass は確認なし・制限解除", yolo.policy === "never" && yolo.approvals === 0
      && JSON.stringify(yolo.sandbox) === JSON.stringify({ type: "dangerFullAccess" }));
    t.ok("resume にも Bypass の設定を送る", lastThread.sandbox === "danger-full-access" && lastThread.approvalPolicy === "never");
    for (const [mode, policy, type] of [
      ["full", "never", "workspaceWrite"],
      ["auto", "on-request", "workspaceWrite"],
      ["ask", "untrusted", "workspaceWrite"],
      ["readonly", "on-request", "readOnly"],
      ["unknown", "untrusted", "workspaceWrite"],
    ]) {
      await run("yolo", initial.id);
      const restored = await run(mode, initial.id);
      t.ok(`Bypass → ${mode}: 承認設定と sandbox 制限を復元`, restored.policy === policy
        && restored.sandbox.type === type && restored.sandbox.networkAccess === false);
    }
    const freshYolo = await run("yolo");
    t.ok("新規 Bypass も両方の設定を送る", lastThread.sandbox === "danger-full-access"
      && lastThread.approvalPolicy === "never" && lastTurn.sandboxPolicy.type === "dangerFullAccess"
      && freshYolo.policy === "never");

    const compactRun = (id, threshold) => run("ask", id, "normal", undefined, undefined, threshold);
    const limit = call => call?.params.config?.model_auto_compact_token_limit;
    const newThread = await compactRun(undefined, 170000);
    t.ok("Codex の新規スレッドに自動圧縮の閾値を渡す",
      threadCalls.at(-1)?.method === "thread/start" && limit(threadCalls.at(-1)) === 170000);
    let mark = threadCalls.length;
    await compactRun(newThread.id, 170000);
    const unchanged = threadCalls.slice(mark);
    t.ok("Codex の再開にも同じ閾値を渡し、設定が同じなら読み直さない",
      unchanged.length === 1 && unchanged[0].method === "thread/resume" && limit(unchanged[0]) === 170000);
    mark = threadCalls.length;
    await compactRun(newThread.id, 220000);
    const changed = threadCalls.slice(mark);
    t.ok("Codex の閾値変更時は同じスレッドを外してから新しい閾値で読み直す",
      changed.map(call => call.method).join(",") === "thread/unsubscribe,thread/resume"
      && changed.every(call => call.params.threadId === newThread.id) && limit(changed[1]) === 220000);

    for (const line of [70_000, 123_457, 300_000, 990_000]) {
      mark = threadCalls.length;
      await compactRun(undefined, line);
      const started = threadCalls.slice(mark).find(call => call.method === "thread/start");
      t.ok(`選んだ線 ${line} が Codex の model_auto_compact_token_limit にそのまま入る`, limit(started) === line, String(limit(started)));
    }

    const calls = [];
    globalThis.fetch = async (url, options) => {
      const { method, params } = JSON.parse(options.body);
      calls.push({ url, method, params, auth: options.headers.Authorization });
      const result = method === "tools/list"
        ? { tools: [{ name: "probe", description: "Test", inputSchema: { type: "object" } }] }
        : { content: [{ type: "text", text: "saved: probe.png" }, { type: "image", mimeType: "image/png", data: "YQ==" }] };
      return Response.json({ result });
    };
    const endpoint = { id: "ep-bbbbbbbbbbbb", name: "Test", baseUrl: "https://example.invalid/v1", roles: { main: "x" }, auth: "none" };
    const probe = (endpoint, sessionId, auth, model) => backend.runTurn({
      mode: "ask", cwd: process.cwd(), prompt: "test", locale: "ja", model, endpoint, sessionId, emit() {},
      shellRuntime: { url: "http://localhost/shell", headers: { Authorization: auth } },
    });
    await probe(null, null, "official");
    t.ok("公式は MCP の設定だけを渡す", lastThread.config["mcp_servers.pleiad_shell"]?.enabled
      && !("dynamicTools" in lastThread) && !calls.length);
    const created = await probe(endpoint, null, "first");
    const tool = lastThread.dynamicTools?.[0];
    t.ok("互換は個別の関数だけを登録し、定義に認証情報を含めない", tool?.type === "function"
      && tool.name === "pleiad_shell__probe" && tool.deferLoading === false && tool.inputSchema.type === "object"
      && !JSON.stringify(tool).includes("first") && !lastThread.config["mcp_servers.pleiad_shell"]);
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ply-compat-tools-"));
    rollout = path.join(dir, "rollout.jsonl");
    const save = dynamic_tools => fs.writeFile(rollout, JSON.stringify({ type: "session_meta",
      payload: { instructions: "x".repeat(70000), dynamic_tools } }) + "\n");
    await save([tool]);
    await probe(endpoint, created.sessionId, "second");
    t.ok("再開時に Codex が保存した関数と同じサーバーを二重登録しない", !lastThread.config["mcp_servers.pleiad_shell"]);
    const result = await handlers.onRequest("item/tool/call", { tool: tool.name, arguments: { value: 1 } });
    const call = calls.at(-1);
    t.ok("再開は今の会話の認証で元の名前と引数を送り、画像対応が不明なら保存先の文字だけを残す",
      !lastThread.dynamicTools && call.auth === "second" && call.method === "tools/call" && call.params.name === "probe"
      && call.params.arguments.value === 1 && result.success && result.contentItems[0].text === "saved: probe.png"
      && result.contentItems[1].text.includes("画像") && !JSON.stringify(result).includes("YQ=="));
    await save(undefined);
    const models = { ...endpoint, modelInfo: { x: { vision: true }, y: { vision: false } } };
    await probe(models, created.sessionId, "third", "y");
    const hidden = await handlers.onRequest("item/tool/call", { tool: tool.name });
    t.ok("旧会話は MCP を残し、選択したモデルが画像非対応なら画像を省く",
      lastThread.config["mcp_servers.pleiad_shell"]?.enabled && hidden.contentItems.every(b => b.type === "inputText"));
    await fs.unlink(rollout);
    await probe(models, created.sessionId, "fourth", "x");
    const shown = await handlers.onRequest("item/tool/call", { tool: tool.name });
    t.ok("記録を読めなければ MCP を残し、画像対応なら画像を渡す",
      lastThread.config["mcp_servers.pleiad_shell"]?.enabled && shown.contentItems[1].imageUrl === "data:image/png;base64,YQ==");
    const count = calls.length;
    const rejected = await handlers.onRequest("item/tool/call", { tool: "pleiad_control__probe" });
    t.ok("この会話にないツールは呼ばず、道具の失敗で返す", rejected.success === false && rejected.contentItems[0]?.type === "inputText" && calls.length === count);

    // 共有の app-server を切り替えたら、model/list の覚え書きは捨てる（切り替えた版と一覧が食い違わない）
    await backend.models(process.cwd());
    const cachedReads = modelReads;
    await backend.models(process.cwd());
    t.ok("モデルの一覧は TTL の間読み直さない", modelReads === cachedReads, `${cachedReads} -> ${modelReads}`);
    await backend.restartExecutable();
    await backend.models(process.cwd());
    t.ok("実行ファイルの切り替えの後はモデルの一覧を取り直す", modelReads === cachedReads + 1, `${cachedReads} -> ${modelReads}`);
  } finally {
    globalThis.fetch = originalFetch;
    if (rollout) await fs.rm(path.dirname(rollout), { recursive: true, force: true });
    Object.assign(rpc, originals);
  }
}
