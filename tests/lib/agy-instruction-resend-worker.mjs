// 発言の前に足す指示（Pleiad の指示・委譲の説明・作業場所の指示ファイル）を毎ターンは送らず、要る回だけ送ることを、別プロセスで確かめる。
// 送る回: この agy でまだ送っていない・内容が変わった・圧縮の後・送ってから 10 ターン目。中断・失敗したターンは送った記録を確定しない。
// Visualize の説明は発言ではなく起動時のシステムプロンプトに入る。
// バックエンドは置き場（AGENT_HOST_DATA）を掃除・書き込みするので、置き場を一時ディレクトリにしてから読み込む。
// 判定は { label, pass, detail } の配列を JSON で stdout に出す（tests/unit/antigravity-instruction-resend.mjs が t.ok にする）
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "agent-host-agy-resend-")));
process.env.AGENT_HOST_DATA = scratch;
process.env.PLEIAD_AGY_BIN = `node "${path.join(ROOT, "tests", "lib", "fake-agy.mjs")}"`;
process.env.FAKE_AGY_PID_FILE = path.join(scratch, "pids.json");
process.env.FAKE_AGY_ANNOUNCE_FIRST = "1";   // /compact のコマンドの一覧を先に知らせる
const home = await fs.mkdtemp(path.join(scratch, "home-"));
process.env.USERPROFILE = home;
process.env.HOME = home;
const cwd = await fs.mkdtemp(path.join(scratch, "cwd-"));

const { backend } = await import("../../core/backends/antigravity.mjs");
const { INSTRUCTIONS_RESEND_TURNS } = await import("../../core/backends/antigravity-context.mjs");

const checks = [];
const ok = (label, pass, detail = "") => checks.push({ label, pass: Boolean(pass), detail: String(detail) });
const pids = async () => JSON.parse(await fs.readFile(process.env.FAKE_AGY_PID_FILE, "utf8").catch(() => "[]")).length;
const VIZ = "VIZ-RESEND-MARK";

let sessionId = null;
// 1 ターン回し、agy が受けた本文（wire-all の返事）と結果を返す
async function turn(prompt, added, { signal = null, onPromptDelivered = null } = {}) {
  const events = [];
  let result = null, error = null;
  try {
    result = await backend.runTurn({ prompt, sessionId, cwd, mode: "yolo", model: "", effort: "", emit: (e) => events.push(e), signal, control: null,
      addedInstructions: added, visualizeInstructions: VIZ, onPromptDelivered });
  } catch (e) { error = e; }
  sessionId ??= result?.sessionId ?? events.find((e) => e.type === "session")?.sessionId ?? null;
  const text = events.filter((e) => e.type === "text.delta").map((e) => e.text).join("");
  let wire = null;
  try { wire = JSON.parse(text).wire ?? null; } catch {}
  return { text, wire, outcome: events.findLast((e) => e.type === "turnResult")?.outcome ?? null, error };
}
const show = (r) => JSON.stringify({ outcome: r.outcome, wire: (r.wire ?? r.text).slice(0, 200), error: r.error?.message });

try {
  const t1 = await turn("wire-all", "ADDED-V1");
  ok("最初のターンは指示を発言の前に足す", t1.wire?.includes("ADDED-V1") && t1.wire.endsWith("wire-all"), show(t1));
  ok("Visualize の説明は発言に足さない", t1.wire !== null && !t1.wire.includes(VIZ), show(t1));
  const spawned = await pids();

  const t2 = await turn("system-prompt", "ADDED-V1");
  ok("Visualize の説明は起動時のシステムプロンプトに入る", t2.text.includes(VIZ), show(t2));
  const t3 = await turn("wire-all", "ADDED-V1");
  ok("同じ agy で内容の変わらない指示は足さない", t3.wire === "wire-all", show(t3));

  const t4 = await turn("wire-all", "ADDED-V2");
  ok("指示が変わったターンは送り直す", t4.wire?.includes("ADDED-V2"), show(t4));

  // 中断したターン: 足しても記録は確定しないので、次のターンも足す
  const abort = new AbortController();
  const t5 = await turn("[slow]", "ADDED-V3", { signal: abort.signal, onPromptDelivered: () => abort.abort() });
  ok("中断したターンは中断で終わる", t5.outcome === "aborted", show(t5));
  const t6 = await turn("wire-all", "ADDED-V3");
  ok("中断したターンの次は同じ指示をもう一度足す", t6.wire?.includes("ADDED-V3"), show(t6));
  const t7 = await turn("wire-all", "ADDED-V3");
  ok("正常に終えたターンの後は足さない", t7.wire === "wire-all", show(t7));

  // 失敗したターン: 同じく確定しない
  const t8 = await turn("[fail]", "ADDED-V4");
  ok("失敗したターンは失敗で終わる", t8.outcome === "error" && Boolean(t8.error), show(t8));
  const t9 = await turn("wire-all", "ADDED-V4");
  ok("失敗したターンの次は同じ指示をもう一度足す", t9.wire?.includes("ADDED-V4"), show(t9));
  ok("中断・失敗の間も同じ agy を使い回す（起こし直しで足したのではない）", await pids() === spawned, `${spawned} -> ${await pids()}`);

  // 送ってから 10 ターン目に送り直す
  const skipped = [];
  for (let i = 1; i < INSTRUCTIONS_RESEND_TURNS; i++) skipped.push(await turn("wire-all", "ADDED-V4"));
  ok(`送ってから ${INSTRUCTIONS_RESEND_TURNS - 1} ターンは足さない`, skipped.every((r) => r.wire === "wire-all"), skipped.map(show).join(" | "));
  const t10 = await turn("wire-all", "ADDED-V4");
  ok(`送ってから ${INSTRUCTIONS_RESEND_TURNS} ターン目は送り直す`, t10.wire?.includes("ADDED-V4"), show(t10));
  const t11 = await turn("wire-all", "ADDED-V4");
  ok("送り直した次のターンは足さない", t11.wire === "wire-all", show(t11));

  // 圧縮の後は送り直す
  const compaction = [];
  await backend.compact({ sessionId, emit: (e) => compaction.push(e), cwd });
  ok("圧縮が終わる", compaction.some((e) => e.type === "compaction" && e.phase === "complete"), JSON.stringify(compaction.filter((e) => e.type === "compaction")));
  const t12 = await turn("wire-all", "ADDED-V4");
  ok("圧縮の後のターンは送り直す", t12.wire?.includes("ADDED-V4"), show(t12));
  const t13 = await turn("wire-all", "ADDED-V4");
  ok("圧縮の後に送った次のターンは足さない", t13.wire === "wire-all", show(t13));

  // agy を畳んで起こし直した（再起動・付け直しと同じく新しい entry）ターンは送り直す
  backend.releaseConversation(sessionId);
  const t14 = await turn("wire-all", "ADDED-V4");
  ok("agy を起こし直したターンは送り直す", t14.wire?.includes("ADDED-V4"), show(t14));
  backend.releaseConversation(sessionId);
} catch (e) {
  ok("worker が最後まで走る", false, e?.stack ?? e);
} finally {
  process.stdout.write(JSON.stringify(checks));
  await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  process.exit(0);
}
