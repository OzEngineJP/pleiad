// Codex の再開は、会話に記録された provider id で行う（互換の接続先。#134 の改名の前提）。
// 本物の codex（0.169）と同じ検査をする偽の Codex（FAKE_CODEX_STRICT_PROVIDER=1）と話す。LLM は呼ばない。
// 接続先の鍵を替えると計算した id が変わり、Codex は外して読み直す（thread/unsubscribe → thread/resume）。
//   - 別の接頭辞（pleiad_）で記録された会話が再開できる
//   - 記録と同じ接頭辞（ply_）の会話でも、API キーを変えた後に再開でき、次のターンは新しいキーで走る
//   - 新しい会話は今までどおり計算した id（ply_…）で作る
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { startServer, ROOT } from "../lib/server.mjs";
import { open } from "../lib/ws-client.mjs";
import { startFakeCompatApi } from "../lib/fake-compat-api.mjs";

export const name = "server-codex-recorded-provider";
export const title = "Codex: 記録された provider id で再開する（別の接頭辞の会話・API キーを変えた後）";

const keyOf = (c) => "sk-compat-" + c.repeat(24);
const KEYS = { a1: keyOf("a"), a2: keyOf("b"), b1: keyOf("c"), b2: keyOf("d"), c1: keyOf("e"), c2: keyOf("f") };

export default async function (t) {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), "agent-host-recorded-provider-"));
  const log = path.join(scratch, "fake-codex.log");
  const control = path.join(scratch, "fake-codex.control");
  const launcher = path.join(scratch, "launch-fake-codex.mjs");
  await fs.writeFile(launcher, `await import(${JSON.stringify(pathToFileURL(path.join(ROOT, "tests/lib/fake-codex.mjs")).href)});\n`);
  const api = await startFakeCompatApi({ keys: Object.values(KEYS), auth: "bearer", models: ["vendor/fake-large"] });
  const server = await startServer({ dataDir: scratch, env: { AGENT_HOST_BACKENDS: "fake,codex",
    AGENT_HOST_CODEX_BIN: `node "${launcher}"`, FAKE_CODEX_LOG: log, FAKE_CODEX_CONTROL: control, FAKE_CODEX_STRICT_PROVIDER: "1" } });
  const c = await open({ port: server.port, token: server.token, autoAllow: true });
  const cmd = (command, args) => c.cmd(command, args);
  const entries = async () => (await fs.readFile(log, "utf8").catch(() => "")).split("\n").filter(Boolean).map(l => JSON.parse(l));
  const failText = (r) => r?.message ?? r?.events?.find(e => e.type === "turnResult")?.error ?? "";
  const base = api.url + "/v1";
  try {
    // 接続先を登録し、その接続先の会話で 1 ターン走らせ、鍵を替えてもう 1 ターン走らせる
    const scenario = async ({ label, record, key1, key2, readFails = false }) => {
      await fs.writeFile(control, record);
      const input = { agent: "codex", name: `偽の Responses ${label}`, preset: "custom", baseUrl: base, authMode: "bearer", key: key1, roles: { main: "vendor/fake-large" } };
      const checked = await cmd("compatEndpointCheck", { input });
      const { id } = await cmd("compatEndpointSave", { input, receipt: checked.receipt });
      const { sessionId } = await cmd("newSession", { backend: "codex", cwd: ROOT });
      await cmd("setTurnSettings", { sessionId, endpoint: id });
      const first = await c.runTurn({ sessionId, prompt: `${label} first` });
      const start = (await entries()).filter(e => e.method === "thread/start").at(-1);
      const threadId = start.threadId;
      const turns = async () => (await entries()).filter(e => e.method === "turn/start" && e.threadId === threadId);
      const before = (await turns()).at(-1);
      if (readFails) await fs.writeFile(control, `${record} thread-read-no-provider`);
      const input2 = { ...input, key: key2 };
      const checked2 = await cmd("compatEndpointCheck", { input: input2, id });
      await cmd("compatEndpointSave", { input: input2, receipt: checked2.receipt, id });
      const second = await c.runTurn({ sessionId, prompt: `${label} after key change` }).catch(e => e);
      const after = (await turns()).at(-1);
      return { start, first, second, before, after, threadId };
    };
    const hidden = (p) => JSON.stringify({ ...p, bearer: p?.bearer ? "(set)" : null });

    // ---- A: 別の版が作った会話（記録は pleiad_。この版が計算するのは ply_）
    const a = await scenario({ label: "A", record: "record-prefix:ply_>pleiad_", key1: KEYS.a1, key2: KEYS.a2 });
    t.ok("新しい会話は今までどおり計算した id（ply_ep_…）で作る", a.first.outcome === "ok" && /^ply_ep_/.test(a.start.modelProvider ?? ""), String(a.start.modelProvider));
    t.ok("pleiad_ で記録された会話を、鍵を替えた後も再開できる", a.second.outcome === "ok", String(failText(a.second)));
    t.ok("再開した会話の次のターンは新しい鍵・今の URL で走る", a.after?.provider?.bearer === KEYS.a2 && a.after.provider.baseUrl === base, hidden(a.after?.provider));
    t.ok("再開は記録された id（pleiad_…）の名前で行う", /^pleiad_ep_/.test(a.after?.provider?.id ?? ""), String(a.after?.provider?.id));

    // ---- B: 記録と同じ接頭辞（ply_）。API キーを変えると計算した id のハッシュが変わる
    const b = await scenario({ label: "B", record: "", key1: KEYS.b1, key2: KEYS.b2 });
    t.ok("API キーを変えた後も、その接続先で作った会話を再開できる", b.first.outcome === "ok" && b.second.outcome === "ok", String(failText(b.second)));
    t.ok("次のターンは新しい鍵で走る", b.after?.provider?.bearer === KEYS.b2 && b.after.provider.baseUrl === base, hidden(b.after?.provider));
    t.ok("再開は会話に記録された id の名前で行う（計算した id が変わっても）", Boolean(b.before?.provider?.id) && b.after?.provider?.id === b.before.provider.id, `${b.before?.provider?.id} → ${b.after?.provider?.id}`);

    // ---- C: 記録を読めない（thread/read が modelProvider を返さない版）。断られた再開のエラー文の記録された id で 1 回だけやり直す
    const r = await scenario({ label: "C", record: "record-prefix:ply_>pleiad_", key1: KEYS.c1, key2: KEYS.c2, readFails: true });
    const resumes = (await entries()).filter(e => e.method === "thread/resume" && e.threadId === r.threadId);
    t.ok("記録を読めなくても、断られた再開を記録された id でやり直して再開できる", r.second.outcome === "ok" && /^pleiad_ep_/.test(r.after?.provider?.id ?? ""), String(failText(r.second)));
    t.ok("やり直しは新しい鍵で行う", r.after?.provider?.bearer === KEYS.c2, hidden(r.after?.provider));
    t.ok("やり直しは 1 回だけ（記録された id での再開は 1 本）", resumes.length === 1, String(resumes.length));
  } finally {
    c.close();
    await server.stop();
    await api.close();
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}
