// ツール呼び出しのまとまり（web/tool-bundle.mjs）の数え方と、1 行・結果の形（web/render.mjs）、完了通知の読み取り（web/task-notice.mjs）。
// まとまりの組み立て: 本文で切れる・委譲で切れる・件数と内訳・失敗の数・変更したファイル数。
// 承認待ちがまとまりの中に入る、入れ替わり・遡りの動きは実ブラウザーで見る（tests/browser/tool-bundle.cjs）。
//
// DOM シムは tests/run.mjs が入口で入れている。
import { bundleStats, splitToolCalls, clock, secs } from "../../web/tool-bundle.mjs";
import { historyBodies, renderToolCall, withReactHistory } from '../lib/history-react.mjs';
import { applyToolResult, applyToolHints, applySubagentTools, toolChange, exitCodeOf, failureLine, isDelegateToolName } from "../../web/render.mjs";
import { isPleiadDelegateToolName } from "../../web/delegate-result.mjs";
import { terminalView, batchTerminalUpdates } from '../../web/terminal.mjs';
import { toolNodes } from "../../web/channels/thread-tools.mjs";
import { parseTaskNotice } from "../../web/task-notice.mjs";

export const name = "tool-bundle";
export const title = "ツールのまとまり: 数え方・区切り・1 行の形・完了通知の読み取り";

const text = (node) => String(node?.textContent ?? "").replace(/\s+/g, " ").trim();
const item = (verb, extra = {}) => ({ verb, ...extra });

export default withReactHistory(async function (t) {
  t.ok("ツールの経過は1分未満も m:ss、1時間以上は h:mm:ss", secs(0) === "0:00" && secs(59000) === "0:59" && secs(61000) === "1:01" && secs(3661000) === "1:01:01");
  {
    const boxes = [terminalView(), terminalView()];
    const paint = boxes.map(box => historyBodies().terminal(box, false));
    const reads = [], writes = [];
    for (const [i, box] of boxes.entries()) {
      box.textContent = 'old';
      let position = i ? 900 : 100;
      Object.defineProperties(box, {
        scrollHeight: { get: () => { reads.push(i); return box.textContent.includes('new') ? 1200 : 1000; } },
        clientHeight: { value: 100 },
        scrollTop: { get: () => position, set: value => { position = value; writes.push(reads.length); } },
      });
    }
    batchTerminalUpdates(() => {
      paint[0]({ output: 'superseded' });
      paint[0]({ output: 'new reading' });
      paint[1]({ output: 'new following' });
    });
    t.ok('端末の一括復元は最新の出力を使い、読み返す位置と末尾への追従を保つ', boxes[0].scrollTop === 100 && boxes[1].scrollTop === 1200 && boxes[0].textContent.includes('new reading') && !boxes[0].textContent.includes('superseded'));
    t.ok('端末のスクロールは位置をまとめて読んだ後に反映する', writes.length === 2 && writes.every(count => count === reads.length));
  }
  // ---- 数え方
  {
    const st = bundleStats([
      item("読む"), item("読む"), item("検索"), item("実行"), item("実行"), item("実行", { err: true }), item("編集", { change: { path: "D:/x/a.mjs", add: 3, del: 1 } }),
    ]);
    t.ok("件数と、動詞ごとの内訳（多い順）", st.count === 7 && st.mix[0][0] === "実行" && st.mix[0][1] === 3 && st.mix[1][0] === "読む" && st.mix[1][1] === 2, JSON.stringify(st.mix));
    t.ok("同数なら読む・検索…実行の順", bundleStats([item("実行"), item("読む")]).mix.map((m) => m[0]).join() === "読む,実行");
    t.ok("失敗の数は走り終えたものだけ", st.errors === 1 && bundleStats([item("実行", { err: true, running: true })]).errors === 0);
    t.ok("変更したファイルは 1 件（−1 +3）", st.files.length === 1 && st.files[0].name === "a.mjs" && st.files[0].add === 3 && st.files[0].del === 1);
  }
  {
    const files = bundleStats([
      item("編集", { change: { path: "D:\\x\\a.mjs", add: 2, del: 1 } }),
      item("編集", { change: { path: "D:\\x\\a.mjs", add: 5, del: 0 } }),
      item("書く", { change: { path: "D:/x/b.mjs", add: 12, del: 0 } }),
      item("編集", { change: { path: "D:/x/c.mjs", add: 1, del: 1 }, err: true }),
      item("編集", { change: { path: "D:/x/d.mjs", add: 1, del: 1 }, running: true }),
    ]).files;
    t.ok("同じファイルへの変更は 1 つにまとめ、失敗・実行中の変更は数えない",
      files.length === 2 && files[0].add === 7 && files[0].del === 1 && files[0].name === "a.mjs" && files[1].name === "b.mjs", JSON.stringify(files));
  }
  t.ok("経過は m:ss、1 時間以上は h:mm:ss", clock(71) === "1:11" && clock(0) === "0:00" && clock(9) === "0:09" && clock(3725) === "1:02:05" && clock(43200) === "12:00:00");

  // ---- 区切り
  {
    const isDelegate = (c) => c.delegate === true;
    const seg = splitToolCalls([{ n: 1 }, { n: 2 }, { n: 3, delegate: true }, { n: 4 }, { n: 5, delegate: true }, { n: 6, delegate: true }, { n: 7 }], isDelegate);
    t.ok("委譲はまとまりの外に 1 件ずつ出て、まとまりはそこで切れる",
      seg.map((s) => s.type === "bundle" ? `b${s.calls.length}` : "d").join() === "b2,d,b1,d,d,b1", seg.map((s) => s.type).join());
    t.ok("空なら何も出さない", splitToolCalls([], isDelegate).length === 0);
    t.ok("委譲のツール名の判定（Task・Agent・pleiad_delegate）", isDelegateToolName("Agent") && isDelegateToolName("Task") && isDelegateToolName("mcp__pleiad_agents__pleiad_delegate") && !isDelegateToolName("Bash") && !isDelegateToolName("mcp__x__delegate_all"));
    // バックエンドの申告（subagentTools）で委譲の名前が増える（OpenCode の小文字の task・subagent）
    applySubagentTools(["task", "subagent"]);
    t.ok("申告で委譲のツール名が増える", isDelegateToolName("task") && isDelegateToolName("subagent") && !isDelegateToolName("taskRunner"));
    t.ok("pleiad_delegate だけの判定（バックエンドに依らない）", isPleiadDelegateToolName("mcp__pleiad_agents__pleiad_delegate") && !isPleiadDelegateToolName("task"));
    // スレッドの作業ログの要素分け（web/channels/thread-tools.mjs）: 申告の集合で delegate をまとまりの外に出す
    const calls = [
      { id: "a", name: "Bash", input: {}, result: { text: "x" } },
      { id: "b", name: "task", input: { description: "子へ" }, result: { text: "y" } },
      { id: "c", name: "Grep", input: {}, result: { text: "z" } },
    ];
    const declared = toolNodes(calls, { projectTool: historyBodies(), subagentTools: ["task", "subagent"] });
    t.ok("作業ログ: 申告された task は委譲としてまとまりの外に 1 件ずつ", declared.nodes.length === 3 && declared.bundles.length === 0);
    const plain = toolNodes(calls, { projectTool: historyBodies() });
    t.ok("作業ログ: 申告が無ければ task はまとまりの中（既定の一覧のまま）", plain.nodes.length === 1 && plain.bundles.length === 1);
  }

  // ---- 変えた量
  {
    const edit = toolChange("Edit", { file_path: "a.mjs", old_string: "x\ny", new_string: "x\nz\nw" });
    t.ok("編集の量は変わった行だけ（−1 +2）", edit?.del === 1 && edit?.add === 2, JSON.stringify(edit));
    t.ok("書き込みは全部が追加", toolChange("Write", { file_path: "b.mjs", content: "a\nb\nc" })?.add === 3);
    t.ok("読むツールは変更ではない", toolChange("Read", { file_path: "a.mjs" }) === null && toolChange("Bash", { command: "ls" }) === null);
  }

  // ---- Codex・agy の変更（バックエンドが申告した shape で決める）
  {
    applyToolHints({ fileChange: { label: "編集", shape: "edit" }, write_file: { label: "書く", shape: "write" }, edit_file: { label: "編集", shape: "edit" }, commandExecution: { label: "実行", shape: "shell" } });
    const codex = toolChange("fileChange", { files: ["D:/x/a.mjs", "D:/x/b.mjs"] });
    t.ok("Codex の fileChange: パスの一覧からファイル数だけ数える（量は 0）", codex?.paths?.length === 2 && codex.add === 0 && codex.del === 0, JSON.stringify(codex));
    const st = bundleStats([item("編集", { change: codex }), item("編集", { change: { path: "D:/x/a.mjs", add: 3, del: 1 } })]);
    t.ok("同じファイルは量を足して 1 つ、別のファイルは別に数える", st.files.length === 2 && st.files.find((f) => f.name === "a.mjs").add === 3, JSON.stringify(st.files));
    const agyWrite = toolChange("write_file", { TargetFile: "D:/x/n.mjs", CodeContent: "a\nb\nc" });
    t.ok("agy の write_file: 書いた行数", agyWrite?.path === "D:/x/n.mjs" && agyWrite.add === 3, JSON.stringify(agyWrite));
    const agyEdit = toolChange("edit_file", { TargetFile: "D:/x/n.mjs", TargetContent: "a\nb", ReplacementContent: "a\nc\nd" });
    t.ok("agy の edit_file: 変わった行", agyEdit?.del === 1 && agyEdit.add === 2, JSON.stringify(agyEdit));
    // 新しい agy のファイルのツールは、パスを大文字始まりの Path で渡す
    applyToolHints({ read_file: { label: "読む", shape: "read" } });
    const pathCard = renderToolCall("read_file", { Path: "C:\\work\\issue_104.json", StartLine: 1 });
    t.ok("agy の read_file: Path のパスがカードに出る（パスなしにならない）", text(pathCard.querySelector(".tc-main")).includes("issue_104.json"), text(pathCard.querySelector(".tc-main")));
    const pathWrite = toolChange("write_file", { Path: "D:/x/n.mjs", Content: "a", CodeContent: "a\nb" });
    t.ok("agy の write_file: Path でも変更のパスを拾う", pathWrite?.path === "D:/x/n.mjs", JSON.stringify(pathWrite));
    t.ok("shell 形のツールは変更ではない", toolChange("commandExecution", { command: "ls" }) === null);
    const card = renderToolCall("fileChange", { files: ["D:/x/a.mjs", "D:/x/b.mjs"] });
    applyToolResult(card, { text: "ok", isError: false });
    t.ok("Codex の fileChange: 主役は最初のファイル。右端は空（結果の要約は行に出さない）", text(card.querySelector(".tc-main")).includes("a.mjs") && text(card.querySelector(".tc-res")) === "", text(card.querySelector(".tc-res")));
  }

  // ---- 押さずに決着した承認: 結果が届いたら承認カードを外して行を戻す
  {
    const row = renderToolCall("Write", { file_path: "D:/x/a.mjs", content: "a" });
    const shell = row.querySelector(".tc-details");
    shell.hidden = true;
    row.classList.add("tc-waiting");
    const box = document.createElement("div"); box.className = "tc-appr";
    row.append(box);
    applyToolResult(row, { text: "ok", isError: false });
    t.ok("結果が届いたら承認カードは外れ、行が戻る", row.querySelector(".tc-appr") === null && shell.hidden === false && !row.classList.contains("tc-waiting") && row.classList.contains("tc-done"));
  }

  // ---- 1 行と結果
  {
    const edit = renderToolCall("Edit", { file_path: "D:/x/a.mjs", old_string: "a\nb", new_string: "c\nd\ne" });
    applyToolResult(edit, { text: "updated", isError: false });
    t.ok("編集: 右端は空（量の要約は行に出さない）・開くと主タブに差分", text(edit.querySelector(".tc-res")) === "" && edit.querySelector(".tc-diff") != null && edit.querySelector(".tc-pane-main").querySelector(".tc-diff") != null, text(edit.querySelector(".tc-res")));
    t.ok("編集: 主役は対象ファイル", text(edit.querySelector(".tc-main")).includes("a.mjs"));

    const bash = renderToolCall("Bash", { command: "node tests/run2.mjs", description: "全体のテスト" });
    applyToolResult(bash, { text: "Error: Cannot find module 'x'\n    at Module._resolveFilename\nNode.js v22\nExit code 1", isError: true });
    t.ok("失敗: 「✕ 失敗 · exit 1」と要点の 1 行", text(bash.querySelector(".tc-res")).includes("exit 1") && text(bash.querySelector(".tc-errline")).startsWith("Error: Cannot find module"), text(bash.querySelector(".tc-res")) + " / " + text(bash.querySelector(".tc-errline")));
    t.ok("失敗の行は tc-error", bash.classList.contains("tc-error"));
    t.ok("失敗の再送でも要点は 1 つ", (applyToolResult(bash, { text: "boom", isError: true }), bash.querySelectorAll(".tc-errline").length === 1));

    const out = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join("\n");
    const run = renderToolCall("Bash", { command: "npm test" });
    applyToolResult(run, { text: out, isError: false });
    const term = run.querySelector(".tc-term");
    t.ok("実行: 出力は主タブの端末面（$ コマンド＋出力）", term != null && text(term).includes("$ npm test") && text(term).includes("line 30"), text(term).slice(0, 80));
    t.ok("実行: 右端は空（行数の要約は行に出さない）", text(run.querySelector(".tc-res")) === "", text(run.querySelector(".tc-res")));
    t.ok("実行: 生の出力は「入力」の面の折りたたみの奥に残る", run.querySelector(".tc-json").querySelector(".tc-out") != null);

    const glob = renderToolCall("Glob", { pattern: "tests/unit/*login*.mjs" });
    applyToolResult(glob, { text: "tests/unit/login-flow.mjs\ntests/unit/login-retry.mjs", isError: false });
    t.ok("探す: 結果は主タブのファイルの一覧、右端は空", glob.querySelector(".tc-files").querySelectorAll("li").length === 2 && text(glob.querySelector(".tc-res")) === "" && glob.querySelector(".tc-pane-main").querySelector(".tc-files") != null, text(glob.querySelector(".tc-res")));

    const grep = renderToolCall("Grep", { pattern: "retryLogin\\(" });
    applyToolResult(grep, { text: "No matches found", isError: false });
    t.ok("検索: 0 件は主タブの出力として読める（右端は空）", text(grep.querySelector(".tc-res")) === "" && grep.querySelector(".tc-out").outerHTML.includes("No matches found"));

    const mcp = renderToolCall("mcp__composio__COMPOSIO_SEARCH_TOOLS", { queries: [{ use_case: "notion" }], session: { generate_id: true } });
    t.ok("MCP: 入力は「キー 値」の格子", mcp.querySelector(".tc-kv") != null && text(mcp.querySelector(".tc-kv")).includes("queries"));
    t.ok("MCP: 生の JSON は奥の折りたたみ", mcp.querySelector(".tc-json").querySelector(".tc-input") != null);

    const delegate = renderToolCall("mcp__pleiad_agents__pleiad_delegate", { kind: "implement", title: "設定を直す", task: "…" });
    applyToolResult(delegate, { text: "{\"taskId\":\"ply-task-1\"}", isError: false });
    t.ok("委譲: 結果の要約は出さない（子の状態は client が描く）・出力は JSON の奥", text(delegate.querySelector(".tc-res")) === "" && delegate.querySelector(".tc-json").querySelector(".tc-out") != null);
    t.ok("委譲: キーと値の格子は出さない", delegate.querySelector(".tc-kv") == null);
  }
  t.ok("終了コードを読む", exitCodeOf("...\nExit code 2") === 2 && exitCodeOf("exited with code 127") === 127 && exitCodeOf("ok") === null);
  t.ok("失敗の要点: Error: の行、無ければ最後の行", failureLine("a\nb\nError: x\nc") === "Error: x" && failureLine("a\n\nlast line\n") === "last line" && failureLine("") === "");

  // ---- 完了通知
  {
    const ja = parseTaskNotice("[Pleiad タスク完了通知 / ply-task-3f1c2a9e-7b4d-4e11-9c0a-2d5e8f6a1b37]\n実行先: codex\n状態: completed\n依頼: 設定画面の保存を直す\n結果（子エージェントの報告）:\nsave() を直した。\nテストを足した。\n元の依頼に必要な作業を続けてください。");
    t.ok("完了通知（日本語）: id・実行先・状態・依頼・結果", ja?.taskId === "ply-task-3f1c2a9e-7b4d-4e11-9c0a-2d5e8f6a1b37" && ja.backend === "codex" && ja.status === "completed" && ja.task === "設定画面の保存を直す" && ja.result === "save() を直した。\nテストを足した。", JSON.stringify(ja));
    const en = parseTaskNotice("[Pleiad task completion notice / ply-task-aaaa]\nBackend: claude\nStatus: failed\nTask: Fix it\nResult (the child agent's report):\nCould not.\nContinue the work needed for the original request.");
    t.ok("完了通知（英語）", en?.backend === "claude" && en.status === "failed" && en.result === "Could not.", JSON.stringify(en));
    t.ok("まとめ通知・別の文は読まない", parseTaskNotice("[Pleiad タスク完了通知 / 3 件]\n…") === null && parseTaskNotice("こんにちは") === null && parseTaskNotice("") === null);
  }
});
