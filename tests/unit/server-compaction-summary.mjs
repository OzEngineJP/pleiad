// 圧縮の区切りの要約の遅延をサーバー越しに確かめる。要約を持つ区切りが多い会話で、
//   - 頼みに lazySummary: true があるときだけ、開く返答の区切りから要約の本文を外して hasSummary の印にする（古い画面・頼みの無い読み出しは本文つきのまま）
//   - 窓・遡りの返答でも同じ。応答は本文つきの全量よりずっと小さい
//   - GET /compaction-summary が区切りの id で本文を返す（長く覚えさせる・gzip・HEAD）。無い id・無い会話は 404、壊れた頼みは 400、token が無ければ返さない
// 純粋な関数（withoutSummaries・summaryOf）は tests/unit/compaction.mjs
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { startServer } from "../lib/server.mjs";
import { open } from "../lib/ws-client.mjs";

export const name = "server-compaction-summary";
export const title = "loadSession の要約の遅延: 開く返答は要約の本文を運ばず、本文は /compaction-summary から";

const ID = "compaction-summary-612";
const start = Date.parse("2026-11-15T09:00:00+09:00");
const size = x => JSON.stringify(x).length;
const BOUNDARIES = 12;
const BODY = 40_000;
const summaryOf = n => `要約 ${n}\n${"本文 ".repeat(BODY / 3)}終わり ${n}`;

async function seed(dir, cwd) {
  await fs.mkdir(path.join(dir, "conversations"), { recursive: true });
  const messages = [];
  let minute = 0;
  const at = () => new Date(start + (minute++) * 60_000).toISOString();
  for (let n = 0; n < BOUNDARIES; n++) {
    for (let i = 0; i < 3; i++) {
      messages.push({ role: "user", text: `質問 ${n}-${i}`, uuid: `claude:${ID}:u${n}-${i}`, at: at(), backend: "claude" });
      messages.push({ role: "assistant", text: `答え ${n}-${i}`, uuid: `claude:${ID}:a${n}-${i}`, at: at(), backend: "claude" });
    }
    messages.push({ role: "system", kind: "compactSummary", text: "", summary: summaryOf(n), uuid: `claude:${ID}:s${n}`, at: at(), backend: "claude" });
  }
  const info = { sessionId: ID, title: "Compaction summary", cwd, createdAt: start, lastModified: Date.parse(messages.at(-1).at) };
  await fs.writeFile(path.join(dir, "conversations", `${ID}.json`), JSON.stringify({ messages }));
  await fs.writeFile(path.join(dir, "conversations.json"), JSON.stringify({
    [ID]: { segments: [{ backend: "claude", nativeId: `n-${ID}` }], info, backend: "fake", nativeId: null, base: messages.length },
  }));
  await fs.writeFile(path.join(dir, "sessions.json"), JSON.stringify({
    [ID]: { backend: "fake", title: info.title, cwd, createdAt: info.createdAt, lastModified: info.lastModified },
  }));
}

export default async function (t) {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), "agent-host-compaction-summary-"));
  const cwd = path.join(scratch, "work");
  await fs.mkdir(cwd, { recursive: true });
  await seed(scratch, cwd);
  const server = await startServer({ env: { PLEIAD_BACKENDS: "fake" }, dataDir: scratch });
  let client;
  try {
    client = await open(server);
    const http = (url, init) => fetch(`http://127.0.0.1:${server.port}${url}${url.includes("?") ? "&" : "?"}token=${server.token}`, init);
    const summaryUrl = id => `/compaction-summary?sessionId=${ID}&id=${encodeURIComponent(id)}`;

    const win = { lazy: true, lazyInput: true, tail: 30, tailBytes: 256 * 1024 };
    const old = await client.cmd("loadSession", { sessionId: ID, ...win });
    t.ok("（前提）頼みに lazySummary が無い読み出し（古い画面）は、区切りが要約の本文つきのまま",
      old.compactions.length === BOUNDARIES && old.compactions.every(c => typeof c.summary === "string" && c.summary.length > BODY / 2 && !("hasSummary" in c)), `${old.compactions.length}`);

    const next = await client.cmd("loadSession", { sessionId: ID, ...win, lazySummary: true });
    t.ok("lazySummary: true: 区切りの数・順・id はそのままで、要約の本文は無く hasSummary の印だけ",
      next.compactions.length === BOUNDARIES && next.compactions.every(c => !("summary" in c) && c.hasSummary === true)
      && next.compactions.map(c => c.id).join() === old.compactions.map(c => c.id).join());
    t.ok("lazySummary: true: 応答は本文つきの 1/10 未満（区切りの多い会話でも数百 KB に収まる）", size(next) < size(old) / 10, `${size(old)} → ${size(next)}`);

    const everything = await client.cmd("loadSession", { sessionId: ID, lazySummary: true });
    t.ok("lazySummary だけ（窓なし）の全量でも本文は運ばない", everything.compactions.every(c => !("summary" in c) && c.hasSummary === true) && size(everything) < size(old));
    const weird = await client.cmd("loadSession", { sessionId: ID, ...win, lazySummary: "yes" });
    t.ok("lazySummary が真偽でない頼みは古い頼みとして本文を返す", weird.compactions.every(c => typeof c.summary === "string"));
    t.ok("窓の頼みと全量の頼みで、区切りの並びは同じ", JSON.stringify(next.compactions) === JSON.stringify(everything.compactions));

    // ---------------------------------------------------------------- /compaction-summary
    const target = next.compactions[3];
    const original = old.compactions.find(c => c.id === target.id).summary;
    const res = await http(summaryUrl(target.id));
    const body = await res.text();
    t.ok("本文: GET /compaction-summary が区切りの要約をそのまま文字で返す", res.status === 200 && body === original && /^text\/plain/.test(res.headers.get("content-type") ?? ""), `${res.status}`);
    t.ok("本文: 長く覚えさせ（immutable）、直に開かれても実行されない形（nosniff・sandbox）",
      /max-age=31536000/.test(res.headers.get("cache-control") ?? "") && /immutable/.test(res.headers.get("cache-control") ?? "")
      && res.headers.get("x-content-type-options") === "nosniff" && /sandbox/.test(res.headers.get("content-security-policy") ?? "") && /Accept-Encoding/i.test(res.headers.get("vary") ?? ""));
    t.ok("本文: gzip を受ける受け手には縮めて返す（fetch は自分で戻す）", res.headers.get("content-encoding") === "gzip");
    const plain = await http(summaryUrl(target.id), { headers: { "accept-encoding": "identity" } });
    const plainText = await plain.text();
    t.ok("本文: gzip を受けない受け手には縮めずに返す", !plain.headers.get("content-encoding") && plainText === original && Number(plain.headers.get("content-length")) === Buffer.byteLength(plainText));
    const head = await http(summaryUrl(target.id), { method: "HEAD", headers: { "accept-encoding": "identity" } });
    t.ok("本文: HEAD は本文なしで同じ見出しを返す", head.status === 200 && (await head.text()) === "" && Number(head.headers.get("content-length")) === Buffer.byteLength(plainText));
    const all = await Promise.all(next.compactions.map(async c => (await http(summaryUrl(c.id))).text()));
    t.ok("本文: どの区切りも、自分の要約を返す（取り違えない）", all.every((text, i) => text === old.compactions[i].summary));

    const missing = await http(summaryUrl("nothing"));
    t.ok("本文: 無い区切り id は 404（覚えさせない）", missing.status === 404 && /no-store/.test(missing.headers.get("cache-control") ?? "") && !/immutable/.test(missing.headers.get("cache-control") ?? ""));
    const unknownSession = await http(`/compaction-summary?sessionId=nothing-here&id=${encodeURIComponent(target.id)}`);
    t.ok("本文: 無い会話は 404（エラーにしない）", unknownSession.status === 404);
    const noId = await http(`/compaction-summary?sessionId=${ID}`);
    const noSession = await http(`/compaction-summary?id=${encodeURIComponent(target.id)}`);
    const longId = await http(`/compaction-summary?sessionId=${ID}&id=${"a".repeat(600)}`);
    t.ok("本文: 頼みが壊れていれば 400（id なし・会話なし・長すぎる id）", [noId, noSession, longId].every(r => r.status === 400));
    const noToken = await fetch(`http://127.0.0.1:${server.port}${summaryUrl(target.id)}`);
    t.ok("本文: 認証（token）が無ければ返さない", noToken.status >= 400 && !(await noToken.text()).includes("終わり"), `${noToken.status}`);
  } finally {
    client?.close(); await server.stop();
    await fs.rm(scratch, { recursive: true, force: true });
  }
}
