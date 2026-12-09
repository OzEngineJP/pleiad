// 発言単位の分岐・永続化・失敗の共通契約。身代わりの Codex（tests/lib/fake-codex.mjs）を通して、server の共通の処理
// （分岐の境界・実行中の親・保存の失敗・再起動後の系譜）を確かめる。エージェントごとの 1 ターン・中断・失敗・再開の共通の流れは
// tests/unit/backend-common.mjs が見るので、ここでは分岐に関わるものだけを見る。
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { startServer, ROOT } from "../lib/server.mjs";
import { open } from "../lib/ws-client.mjs";
import { checkFork } from "../lib/fork-contract.mjs";
import { excerptOf, fingerprint } from "../../web/outline.mjs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import crypto from "node:crypto";

export const name = "server-fork";
export const title = "発言単位の分岐・永続化・失敗の共通契約";
export default async function(t) {
  const worker = await promisify(execFile)(process.execPath, [path.join(ROOT, "tests/lib/fork-storage-worker.mjs")]);
  t.ok("storage contract", worker.stdout.includes("passed"));
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), "agent-host-fork-"));
  const config = { dataDir: scratch, env: { PLEIAD_BACKENDS: "codex",
    PLEIAD_CODEX_BIN: `node "${path.join(ROOT, "tests/lib/fake-codex.mjs")}"` } };
  let server = await startServer(config);
  const connect = () => open({ port: server.port, token: server.token, autoAllow: true });
  let c = await connect();
  try {
    const first = await c.runTurn({ backend: "codex", cwd: ROOT, prompt: "prefix violet" });
    const id = first.sessionId;
    await c.runTurn({ sessionId: id, prompt: "excluded amber" });
    await checkFork(t, c, { id, cwd: ROOT, firstText: "prefix violet", laterText: "excluded amber" });
    const source = await c.cmd("loadSession", { sessionId: id });
    const outline = await c.cmd("loadSession", { sessionId: id, outline: true });
    t.ok("outline は照合に要る分だけ返す（ツールの入出力と提示を載せない）",
      outline.messages.length === source.messages.length &&
      outline.messages.every((m, i) => m.uuid === source.messages[i].uuid && m.role === source.messages[i].role
        && (m.text ?? "") === (source.messages[i].text ?? "")) &&
      outline.messages.every(m => (m.toolCalls ?? []).every(call => Object.keys(call).join() === "name")) &&
      outline.presents === undefined);
    // 系譜の照合用の概要。本文もツール名も運ばず、指紋と人の発言の抜粋だけ。画面が全文の窓から数える指紋と同じ値になる
    const digest = await c.cmd("loadSession", { sessionId: id, outline: { digest: true } });
    t.ok("outline: { digest: true } は指紋と人の発言の抜粋だけを返し、本文・ツール名を運ばない",
      digest.messages.length === source.messages.length && source.messages.length > 0 &&
      digest.messages.every((m, i) => {
        const full = source.messages[i];
        return m.uuid === full.uuid && m.role === full.role && m.fp === fingerprint(full)
          && !("text" in m) && !("toolCalls" in m) && !("tools" in m)
          && (m.role === "user" && String(full.text ?? "").trim() ? m.ex === excerptOf(full.text) : !("ex" in m));
      }) && digest.messages.some(m => typeof m.ex === "string") && digest.presents === undefined);
    t.ok("outline: true（古い画面）は digest を頼まなければ今までの形のまま",
      outline.messages.every(m => !("fp" in m) && !("ex" in m)));
    const rootChild = await c.cmd('fork', { sessionId: id, beforeMessageId: source.messages[0].uuid });
    const emptyHistory = await c.cmd('loadSession', { sessionId: rootChild.sessionId });
    t.ok('first-message fork starts empty', emptyHistory.messages.length === 0 && emptyHistory.presents.length === 0);
    const rootRow = (await c.cmd('lineage', { sessionId: rootChild.sessionId })).sessions.find(s => s.id === rootChild.sessionId);
    t.ok('empty fork keeps an explicit root boundary', rootRow.parent.sessionId === id && rootRow.parent.beforeMessage === source.messages[0].uuid && rootRow.parent.atMessage === null);
    await c.cmd('saveDraft', { sessionId: rootChild.sessionId, text: 'edited first message', attached: [] });
    t.ok('empty fork saves its draft', (await c.cmd('loadSession', { sessionId: rootChild.sessionId })).draft.text === 'edited first message');
    const rootResult = await c.runTurn({ sessionId: rootChild.sessionId, prompt: 'edited first message' });
    t.ok('empty fork runs without excluded source context', rootResult.outcome === 'ok' &&
      !(await c.cmd('loadSession', { sessionId: rootChild.sessionId })).messages.some(m => m.text?.includes('prefix violet')));
    t.ok('editing leaves source intact', JSON.stringify(source) === JSON.stringify(await c.cmd('loadSession', { sessionId: id })));
    // fake Codex はターンごとに item ID を再利用するため、ホストの実行区間で識別した履歴を使う。
    const editable = await c.cmd('fork', { sessionId: id, upToMessageId: source.messages[1].uuid });
    await c.runTurn({ sessionId: editable.sessionId, prompt: 'second user message' });
    const editSource = (await c.cmd('loadSession', { sessionId: editable.sessionId })).messages;
    const secondUser = editSource.findIndex((m, i) => i > 0 && m.role === 'user');
    const edited = await c.cmd('fork', { sessionId: editable.sessionId, beforeMessageId: editSource[secondUser].uuid });
    const editedMessages = (await c.cmd('loadSession', { sessionId: edited.sessionId })).messages;
    t.ok('later edit excludes the selected user and all following replies',
      JSON.stringify(editedMessages) === JSON.stringify(editSource.slice(0, secondUser)));
    // ［分岐して送る］は 1 つの操作: fork の send で、分岐を作るのと一緒に分岐先の送信待ちへ受け付ける
    const sendId = crypto.randomUUID();
    const sentFrom = c.mark();
    const forked = await c.cmd('fork', { sessionId: id, beforeMessageId: source.messages[0].uuid, send: { messageId: sendId, prompt: 'fork and send' } });
    t.ok('fork の send は分岐と受け付けを一緒に返す', Boolean(forked.sessionId) && forked.accepted?.id === sendId && !forked.sendError, JSON.stringify(forked));
    await c.waitFor(e => e.type === 'turnEnd' && e.sessionId === forked.sessionId, { from: sentFrom });
    const forkedHistory = (await c.cmd('loadSession', { sessionId: forked.sessionId })).messages;
    t.ok('分岐先で 1 回だけ届く（元の会話は変わらない）', forkedHistory.filter(m => m.role === 'user' && m.text === 'fork and send').length === 1
      && JSON.stringify(source) === JSON.stringify(await c.cmd('loadSession', { sessionId: id })));
    const countBefore = (await c.cmd('listSessions')).length;
    const badSend = await c.cmd('fork', { sessionId: id, beforeMessageId: source.messages[0].uuid, send: { messageId: 'bad', prompt: 'x' } }).then(() => null, e => e.message);
    const emptySend = await c.cmd('fork', { sessionId: id, beforeMessageId: source.messages[0].uuid, send: { messageId: crypto.randomUUID(), prompt: '  ' } }).then(() => null, e => e.message);
    t.ok('送る中身が正しくなければ、分岐を作らずに断る', Boolean(badSend) && Boolean(emptySend) && (await c.cmd('listSessions')).length === countBefore);
    const at = source.messages[0].uuid;
    const mark = c.mark();
    await c.cmd("runTurn", { sessionId: id, prompt: "slow" });
    const liveChild = await c.cmd("fork", { sessionId: id, upToMessageId: at });
    const liveRoot = await c.cmd('fork', { sessionId: id, beforeMessageId: at });
    t.ok('first-message edit during a turn preserves running parent',
      (await c.cmd('loadSession', { sessionId: liveRoot.sessionId })).messages.length === 0 &&
      (await c.cmd('running')).turns.some(turn => turn.sessionId === id));
    const liveHistory = await c.cmd("loadSession", { sessionId: liveChild.sessionId });
    t.ok("running source forks at exact boundary", liveHistory.messages.length === 1 && liveHistory.messages[0].uuid === at);
    t.ok("fork preserves running parent", (await c.cmd("running")).turns.some(turn => turn.sessionId === id));
    const continued = await c.runTurn({ sessionId: liveChild.sessionId, prompt: "independent child" });
    t.ok("child runs while parent continues", continued.outcome === "ok" && (await c.cmd("running")).turns.some(turn => turn.sessionId === id));
    const tail = await c.cmd("fork", { sessionId: id });
    const content = messages => messages.map(({ uuid, role, text }) => ({ uuid, role, text }));
    t.ok("running tail copies saved history", JSON.stringify(content((await c.cmd("loadSession", { sessionId: tail.sessionId })).messages)) === JSON.stringify(content(source.messages)));
    await c.cmd("fork", { sessionId: id, upToMessageId: "not-persisted" }).then(
      () => t.ok("unpersisted boundary rejected", false), e => t.ok("unpersisted boundary rejected", e.message.includes("まだ履歴")));
    t.ok("failed fork preserves parent", (await c.cmd("running")).turns.some(turn => turn.sessionId === id));
    await c.cmd("abort", { sessionId: id });
    await c.waitFor(e => e.type === "turnEnd" && e.sessionId === id, { from: mark });
    const count = (await c.cmd("listSessions")).length;
    // 会話の本文の置き場（conversations/）をファイルに置き換えて、保存（mkdir）を失敗させる。本物は脇へ退けて後で戻す
    // （索引は DB にあり、本文の保存が先に失敗するので書かれない）
    const index = path.join(scratch, "conversations");
    await fs.rename(index, index + ".aside");
    await fs.writeFile(index, "blocked");
    await c.cmd("fork", { sessionId: id, upToMessageId: at }).then(
      () => t.ok("save failure reported", false), () => t.ok("save failure reported", true));
    t.ok("save failure leaves no visible child", (await c.cmd("listSessions")).length === count);
    await fs.rm(index, { force: true });
    await fs.rename(index + ".aside", index);
    const child = await c.cmd("fork", { sessionId: id, upToMessageId: at, title: "persistent fork" });
    const before = await c.cmd("loadSession", { sessionId: child.sessionId });
    c.close(); await server.stop();
    server = await startServer(config); c = await connect();
    t.ok("restart retains exact transcript", JSON.stringify(before) === JSON.stringify(await c.cmd("loadSession", { sessionId: child.sessionId })));
    const row = (await c.cmd("listSessions")).find(s => s.id === child.sessionId);
    t.ok("restart retains metadata", row?.parent?.atMessage === at && row.parent.sessionId === id &&
      row.title === "persistent fork" && row.status === "fork check" && row.cwd === ROOT);
    // 引き継ぎは記録のファイルを指す。その保存が失敗したら、ターンは始めずに画面へ伝える（記録の置き場を壁にして保存を失敗させる）
    const handoff = path.join(scratch, "conversations", `${child.sessionId}.json`);
    const handoffKept = await fs.readFile(handoff);
    await fs.rm(handoff);
    await fs.mkdir(handoff);
    const failed = await c.runTurn({ sessionId: child.sessionId, prompt: "retry after failure" });
    t.ok("handoff write failure reaches UI", failed.outcome === "error" && failed.events.some(e => e.error));
    const afterFailure = await c.cmd("loadSession", { sessionId: child.sessionId });
    const failureCompletedAt = failed.events.find(e => e.type === "turnEnd")?.completedAt;
    t.ok("handoff failure records completion", Number.isFinite(failureCompletedAt) && afterFailure.completedAt === failureCompletedAt);
    t.ok("handoff failure preserves child history", JSON.stringify({ ...before, completedAt: failureCompletedAt }) === JSON.stringify(afterFailure));
    await fs.rmdir(handoff);
    await fs.writeFile(handoff, handoffKept);
    const result = await c.runTurn({ sessionId: child.sessionId, prompt: "after restart" });
    t.ok("restart resumes child", result.outcome === "ok");
  } finally { c.close(); await server.stop(); }
}
