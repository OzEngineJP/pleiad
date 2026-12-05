// 上限の 1 行を流したあと agy が session/prompt の応答を返さない回（Issue #339）の、内部呼び出し（internalTurn）と /compact を、別プロセスで確かめる。
// 会話のターン本体は tests/unit/server-antigravity.mjs。バックエンドは置き場（AGENT_HOST_DATA）を掃除・書き込みするので、置き場を一時ディレクトリにしてから読み込む。
// 判定は { label, pass, detail } の配列を JSON で stdout に出す（tests/unit/antigravity-refusal-hang.mjs が t.ok にする）
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "agent-host-agy-refusal-")));
process.env.AGENT_HOST_DATA = scratch;
process.env.PLEIAD_AGY_BIN = `node "${path.join(ROOT, "tests", "lib", "fake-agy.mjs")}"`;
process.env.PLEIAD_AGY_REFUSAL_GRACE_MS = "400";
process.env.FAKE_AGY_ACP_LOG = path.join(scratch, "acp.log");
process.env.FAKE_AGY_PID_FILE = path.join(scratch, "pids.json");
// agy の `~` も置き場と同じドライブに置く
const home = await fs.mkdtemp(path.join(scratch, "home-"));
process.env.USERPROFILE = home;
process.env.HOME = home;

const { backend } = await import("../../core/backends/antigravity.mjs");

const checks = [];
const ok = (label, pass, detail = "") => checks.push({ label, pass: Boolean(pass), detail: String(detail) });
const frames = async () => (await fs.readFile(process.env.FAKE_AGY_ACP_LOG, "utf8").catch(() => "")).split("\n").filter(Boolean).map((l) => JSON.parse(l));
// 起こされた agy の pid（fake-agy が FAKE_AGY_PID_FILE に控える）。呼び出しの前からの増え分が、その呼び出しの agy
const pids = async () => JSON.parse(await fs.readFile(process.env.FAKE_AGY_PID_FILE, "utf8").catch(() => "[]"));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e?.code === "EPERM"; } };
// 猶予の後の cancel は通知で、直後に呼び出し側が agy を落とす（close は終わりを待つ）。cancel が agy のログに載るかは落とす速さ次第なので、
// 載ったかは見ない（載るなら 1 回だけ）。確かなのは「呼び出しが返った時点で、起こした agy が残っていない」こと
const cancelCount = async (from) => (await frames()).slice(from).filter((f) => f.method === "session/cancel").length;
const closedAgy = async (from) => { const spawned = (await pids()).slice(from); return spawned.length >= 1 && spawned.every((pid) => !alive(pid)); };

try {
  // ---- 内部呼び出し: 応答が返らなくても、猶予の後に上限（backendLimit）として投げる
  let before = (await frames()).length;
  let spawnedBefore = (await pids()).length;
  let started = Date.now();
  let error = null, value = null;
  try { value = await Promise.race([backend.internalTurn({ prompt: "limit-text-hang" }), new Promise((_, reject) => setTimeout(() => reject(new Error("internalTurn が猶予の後も返らない")), 20_000))]); } catch (e) { error = e; }
  let waited = Date.now() - started;
  ok("内部呼び出しは、上限の 1 行の後に応答が返らなくても上限として投げる", error?.backendLimit && /^Third-party quota reached\./.test(error.message) && value === null && error.backendLimit.resetsAt > Date.now(),
    JSON.stringify({ message: error?.message, backendLimit: error?.backendLimit, waited }));
  ok("内部呼び出しは猶予の後に（15 秒の手前で）返り、起こした agy を残さない", await cancelCount(before) <= 1 && await closedAgy(spawnedBefore) && waited >= 400 && waited < 15_000,
    JSON.stringify({ waited, cancels: await cancelCount(before), spawned: (await pids()).slice(spawnedBefore) }));

  // 応答がすぐ返る従来の経路（上限の 1 行 + end_turn）も上限のまま、普通の返事は返る
  error = null;
  try { await backend.internalTurn({ prompt: "limit-text" }); } catch (e) { error = e; }
  ok("応答が返る上限の 1 行は、従来どおり上限として投げる", Boolean(error?.backendLimit), error?.message);
  const normal = await backend.internalTurn({ prompt: "こんにちは" });
  ok("普通の内部呼び出しは返事を返す", normal?.text?.includes("了解") && !normal.aborted, JSON.stringify(normal?.text));

  // ---- /compact: 応答が返らなくても、猶予の後に cancel して、圧縮の失敗（上限の文）で締める
  const events = [];
  const turn = await backend.runTurn({ prompt: "基準", sessionId: null, cwd: os.tmpdir(), mode: "yolo", model: "", effort: "", emit: (e) => events.push(e), signal: null, control: null });
  const sessionId = turn?.sessionId ?? events.find((e) => e.type === "session")?.sessionId;
  backend.releaseConversation?.(sessionId);
  process.env.FAKE_AGY_COMPACT_LIMIT_HANG = "1";
  process.env.FAKE_AGY_ANNOUNCE_FIRST = "1";
  const compaction = [];
  before = (await frames()).length;
  spawnedBefore = (await pids()).length;
  started = Date.now();
  let compactError = null;
  try { await Promise.race([backend.compact({ sessionId, emit: (e) => compaction.push(e), cwd: os.tmpdir() }), new Promise((_, reject) => setTimeout(() => reject(new Error("compact が猶予の後も返らない")), 20_000))]); } catch (e) { compactError = e; }
  waited = Date.now() - started;
  const failed = compaction.find((e) => e.type === "compaction" && e.phase === "failed");
  ok("/compact は、上限の 1 行の後に応答が返らなくても圧縮の失敗で締める", !compactError && /^Third-party quota reached\./.test(failed?.reason ?? "") && !compaction.some((e) => e.phase === "complete"),
    JSON.stringify({ compactError: compactError?.message, compaction: compaction.filter((e) => e.type === "compaction"), waited }));
  ok("/compact は猶予の後に（15 秒の手前で）返り、起こした agy を残さない", await cancelCount(before) <= 1 && await closedAgy(spawnedBefore) && waited >= 400 && waited < 15_000,
    JSON.stringify({ waited, cancels: await cancelCount(before), spawned: (await pids()).slice(spawnedBefore) }));
} catch (e) {
  ok("worker が最後まで走る", false, e?.stack ?? e);
} finally {
  process.stdout.write(JSON.stringify(checks));
  await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  process.exit(0);
}
